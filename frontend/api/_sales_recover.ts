import { storeConfigured, storeGet, storeSet, storeSetIfAbsent } from "./_store.js";
import { dbSelect, dbUpdate } from "./_supabase.js";
import { telegram, telegramConfig } from "./_telegram.js";
import type { FanRow, ProductRow } from "./_sales_bot.js";
import { promoConfig, withPromo, type PromoConfig, type SaleProduct } from "./_sales_promo.js";

// Recuperar pagamento abandonado (pedido de 05/12/2026: 31 de 50 pedidos
// pendentes eram estrelas sem lembrete nenhum; o Pix ja tinha o de 20 min em
// _sales_cta.ts). Automatico, no processador de cada minuto, so com o
// interruptor ligado em Vendas -> "Recuperar pagamento abandonado":
//
//   1o toque (20 min)  quem gerou a fatura em ESTRELAS e nao pagou: um lembrete
//                      com o botao de pagar de novo (o Pix ja tem o dele).
//                      Uma vez por fa a cada 24 h (fa que gera 3 faturas recebe 1).
//   2o toque (20 h)    quem tem pedido pendente (Pix ou estrelas) de 20 h a 3 dias
//                      atras e nao comprou nada depois: "guardei pra voce" com o
//                      preco da promocao (Vendas -> Promocao) valendo SO para ele
//                      por 24 h. Uma vez por fa a cada 7 dias. Sem preco de
//                      promocao cadastrado para o pacote, nao sai.
//
// Nunca para: VIP ativo, bloqueado, /parar, sem +18, o administrador (ele usa
// "Testar em mim"). Fa de fora recebe em ingles com o preco em estrelas.

const KEY = "luna:recuperar";
const FIRST_MS = 20 * 60_000;
const SECOND_MS = 20 * 3600_000;
const SECOND_MAX_MS = 3 * 86400_000;
const OFFER_S = 24 * 3600;
const FIRST_EVERY_S = 24 * 3600;
const SECOND_EVERY_S = 7 * 86400;
const PER_TICK = 10;
const BUDGET_MS = 10_000;

export interface RecoverConfig {
  enabled: boolean;
  firstPt: string; // {nome} {pacote}
  firstEn: string;
  secondPt: string; // {nome} {pacote} {de} {por}
  secondEn: string;
}

export const DEFAULT_RECOVER: RecoverConfig = {
  enabled: false,
  firstPt: "Oi {nome}, vi que você quase pegou o {pacote} 👀\n\nAinda tá aqui te esperando… é só tocar embaixo que chega na hora 💛",
  firstEn: "Hey {nome}, I saw you almost got my {pacote} 👀\n\nIt's still waiting for you… just tap below and it's yours in a second 💛",
  secondPt: "{nome}, eu guardei o {pacote} pra você 🤫\n\nSó pra você e só até amanhã: de {de} por {por} 🔥 Depois volta ao preço normal ⏳",
  secondEn: "{nome}, I saved my {pacote} just for you 🤫\n\nOnly for you, only for the next 24 hours: {de} → {por} 🔥 Then it goes back to the normal price ⏳",
};

const OFFER = (fanId: string, productId: string) => `luna:oferta:${fanId}:${productId}`;

function clean(raw: unknown, fallback: string): string {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 900) : fallback;
}

export async function recoverConfig(): Promise<RecoverConfig> {
  if (!storeConfigured()) return DEFAULT_RECOVER;
  try {
    const saved = JSON.parse((await storeGet(KEY)) ?? "null");
    if (!saved || typeof saved !== "object") return DEFAULT_RECOVER;
    return {
      enabled: Boolean(saved.enabled),
      firstPt: clean(saved.firstPt, DEFAULT_RECOVER.firstPt),
      firstEn: clean(saved.firstEn, DEFAULT_RECOVER.firstEn),
      secondPt: clean(saved.secondPt, DEFAULT_RECOVER.secondPt),
      secondEn: clean(saved.secondEn, DEFAULT_RECOVER.secondEn),
    };
  } catch {
    return DEFAULT_RECOVER;
  }
}

export async function saveRecover(raw: Record<string, unknown>): Promise<RecoverConfig> {
  const config: RecoverConfig = {
    enabled: Boolean(raw.enabled),
    firstPt: clean(raw.firstPt, DEFAULT_RECOVER.firstPt),
    firstEn: clean(raw.firstEn, DEFAULT_RECOVER.firstEn),
    secondPt: clean(raw.secondPt, DEFAULT_RECOVER.secondPt),
    secondEn: clean(raw.secondEn, DEFAULT_RECOVER.secondEn),
  };
  for (const t of [config.secondPt, config.secondEn]) if (!t.includes("{por}")) throw new Error("A mensagem do 2º toque precisa ter {por} (o preço com desconto).");
  await storeSet(KEY, JSON.stringify(config));
  return config;
}

// a promocao valendo hoje, todos os dias (a oferta individual usa os precos dela)
const always = (promo: PromoConfig): PromoConfig => ({ ...promo, enabled: true, days: [0, 1, 2, 3, 4, 5, 6] });

// Oferta individual ativa (2o toque): o pacote sai pelo preco da promocao para
// esse fa, em qualquer dia, ate vencer. Sem oferta, devolve o pacote como veio.
export async function withOffer<T extends ProductRow>(product: T, fanId: string): Promise<T | SaleProduct> {
  if (!(await offerActive(fanId, product.id))) return product;
  return withPromo(product, always(await promoConfig()));
}

// preco normal e com desconto, em reais (Brasil) ou estrelas (fora); null = sem desconto para esse pacote
// 05/12: oferta individual com validade (upsell do VIP usa 10 min)
export async function grantOffer(fanId: string, productId: string, seconds: number): Promise<void> {
  await storeSet(OFFER(fanId, productId), String(Date.now() + seconds * 1000));
}

export const offerPricesFor = (product: ProductRow, foreign: boolean) => offerPrices(product, foreign);

async function offerPrices(product: ProductRow, foreign: boolean): Promise<{ de: string; por: string } | null> {
  const promo = await promoConfig();
  if (foreign) {
    const { starsConfig, starsPrice } = await import("./_sales_stars.js");
    const stars = await starsConfig();
    const normal = starsPrice(product, stars);
    const off = starsPrice(withPromo(product, always(promo)), stars);
    return normal && off && off < normal ? { de: `⭐ ${normal}`, por: `⭐ ${off}` } : null;
  }
  const { price } = await import("./_sales_bot.js");
  const off = withPromo(product, always(promo));
  return off.price_cents < product.price_cents ? { de: price(product.price_cents), por: price(off.price_cents) } : null;
}

function fill(text: string, fan: Pick<FanRow, "first_name">, extra: Record<string, string>, en: boolean): string {
  const name = (fan.first_name ?? "").trim().split(/\s+/)[0] || (en ? "babe" : "amor");
  return Object.entries({ nome: name, ...extra }).reduce((t, [k, v]) => t.split(`{${k}}`).join(v), text);
}

async function isForeignFan(fan: FanRow): Promise<boolean> {
  const { fanLang } = await import("./_sales_lang.js");
  return (await fanLang(fan)) === "en";
}

async function packTitle(product: ProductRow, en: boolean): Promise<string> {
  if (!en) return product.title;
  const { titleEn } = await import("./_sales_lang.js");
  const { ctaConfig } = await import("./_sales_cta.js");
  return titleEn(product, (await ctaConfig()).titlesEn);
}

// comprou algo (pago/entregue) depois daquele pedido?
async function boughtSince(fanId: string, since: string): Promise<boolean> {
  const rows = await dbSelect<{ id: string }>("sales_orders", `select=id&fan_id=eq.${fanId}&status=in.(pago,entregue)&created_at=gte.${since}&limit=1`).catch(() => []);
  return rows.length > 0;
}

async function sendFirst(token: string, fan: FanRow, product: ProductRow, config: RecoverConfig): Promise<boolean> {
  const en = await isForeignFan(fan);
  const title = await packTitle(product, en);
  await telegram(token, "sendMessage", {
    chat_id: fan.telegram_id,
    text: fill(en ? config.firstEn : config.firstPt, fan, { pacote: title }, en),
    reply_markup: { inline_keyboard: [[{ text: en ? "⭐ Pay now" : "⭐ Pagar agora", callback_data: `stars:${product.id}` }]] },
  });
  return true;
}

async function sendSecond(token: string, fan: FanRow, product: ProductRow, config: RecoverConfig): Promise<boolean> {
  const en = await isForeignFan(fan);
  const prices = await offerPrices(product, en);
  if (!prices) return false;
  // vale ate o horario gravado (offerActive confere)
  await storeSet(OFFER(fan.id, product.id), String(Date.now() + OFFER_S * 1000));
  const title = await packTitle(product, en);
  await telegram(token, "sendMessage", {
    chat_id: fan.telegram_id,
    text: fill(en ? config.secondEn : config.secondPt, fan, { pacote: title, ...prices }, en),
    reply_markup: { inline_keyboard: [[{ text: en ? `🔥 I want it for ${prices.por}` : `🔥 Quero por ${prices.por}`, callback_data: `buy:${product.id}` }]] },
  });
  return true;
}

// a oferta vale ate o horario gravado nela (storeSet nao vence sozinho)
export async function offerActive(fanId: string, productId: string): Promise<boolean> {
  if (!storeConfigured()) return false;
  const until = Number(await storeGet(OFFER(fanId, productId)).catch(() => null));
  return Number.isFinite(until) && until > Date.now();
}

async function blockedByTelegram(e: unknown): Promise<boolean> {
  const msg = e instanceof Error ? e.message : String(e);
  return /blocked|deactivated|chat not found/i.test(msg);
}

// Processador de cada minuto (_sales_cta.ts -> ctaTick). Devolve quantas mensagens saíram.
export async function recoverTick(token: string): Promise<number> {
  const config = await recoverConfig();
  if (!config.enabled) return 0;
  const started = Date.now();
  const now = Date.now();
  const admin = String((await telegramConfig().catch(() => null))?.chatId ?? "");
  const { activeVip } = await import("./_sales_pay.js");
  let sent = 0;

  const eligible = async (fanId: string, since: string): Promise<FanRow | null> => {
    const [fan] = await dbSelect<FanRow>("fans", `select=*&id=eq.${fanId}`).catch(() => [] as FanRow[]);
    if (!fan || fan.blocked_at || fan.opted_out_at || !fan.adult_confirmed_at) return null;
    if (String(fan.telegram_id) === admin) return null;
    if (await boughtSince(fan.id, since)) return null;
    if (await activeVip(fan.id).catch(() => null)) return null;
    return fan;
  };
  const product = async (id: string) => (await dbSelect<ProductRow>("sales_products", `select=*&id=eq.${id}&active=eq.true`).catch(() => [] as ProductRow[]))[0];
  const send = async (fn: () => Promise<boolean>, fan: FanRow): Promise<void> => {
    try {
      if (await fn()) sent++;
    } catch (e) {
      if (await blockedByTelegram(e)) await dbUpdate("fans", `id=eq.${fan.id}`, { blocked_at: new Date().toISOString() }).catch(() => undefined);
    }
  };

  // 1o toque: estrelas esquecidas ha 20 min (ate 1 dia)
  const stars = await dbSelect<{ id: string; fan_id: string; product_id: string; created_at: string }>(
    "sales_orders",
    `select=id,fan_id,product_id,created_at&status=eq.pendente&gateway=eq.estrelas&reminded_at=is.null&created_at=lt.${new Date(now - FIRST_MS).toISOString()}&created_at=gt.${new Date(now - 86400_000).toISOString()}&order=created_at.desc&limit=${PER_TICK * 3}`
  ).catch(() => []);
  for (const order of stars) {
    if (Date.now() - started > BUDGET_MS) break;
    const marked = await dbUpdate("sales_orders", `id=eq.${order.id}&reminded_at=is.null`, { reminded_at: new Date().toISOString() }).catch(() => null);
    if (!marked) continue;
    if (!(await storeSetIfAbsent(`luna:recup1:${order.fan_id}`, order.id, FIRST_EVERY_S).catch(() => false))) continue;
    const fan = await eligible(order.fan_id, order.created_at);
    const p = fan && (await product(order.product_id));
    if (fan && p) await send(() => sendFirst(token, fan, p, config), fan);
  }

  // 2o toque: qualquer pendente de 20 h a 3 dias, uma vez por fa a cada 7 dias
  const old = await dbSelect<{ id: string; fan_id: string; product_id: string; created_at: string }>(
    "sales_orders",
    `select=id,fan_id,product_id,created_at&status=eq.pendente&gateway=in.(pushinpay,estrelas)&created_at=lt.${new Date(now - SECOND_MS).toISOString()}&created_at=gt.${new Date(now - SECOND_MAX_MS).toISOString()}&order=created_at.desc&limit=${PER_TICK * 4}`
  ).catch(() => []);
  const seen = new Set<string>();
  for (const order of old) {
    if (Date.now() - started > BUDGET_MS || sent >= PER_TICK) break;
    if (seen.has(order.fan_id)) continue;
    seen.add(order.fan_id);
    if (await storeGet(`luna:recup2:${order.fan_id}`).catch(() => "?")) continue;
    const fan = await eligible(order.fan_id, order.created_at);
    const p = fan && (await product(order.product_id));
    if (!fan || !p) continue;
    if (!(await storeSetIfAbsent(`luna:recup2:${order.fan_id}`, order.id, SECOND_EVERY_S).catch(() => false))) continue;
    await send(() => sendSecond(token, fan, p, config), fan);
  }
  return sent;
}

// "Testar em mim": o administrador recebe os dois toques do pacote escolhido
// (em portugues ou ingles), com a oferta valendo de verdade para ele por 24 h.
export async function recoverTest(token: string, adminFan: FanRow, productId: string, en: boolean): Promise<void> {
  const config = await recoverConfig();
  const p = (await dbSelect<ProductRow>("sales_products", `select=*&id=eq.${productId}`))[0];
  if (!p) throw new Error("Pacote não encontrado.");
  const as = { ...adminFan };
  const title = await packTitle(p, en);
  await telegram(token, "sendMessage", {
    chat_id: as.telegram_id,
    text: `🧪 Teste do 1º toque (20 min depois das estrelas):\n\n${fill(en ? config.firstEn : config.firstPt, as, { pacote: title }, en)}`,
    reply_markup: { inline_keyboard: [[{ text: en ? "⭐ Pay now" : "⭐ Pagar agora", callback_data: `stars:${p.id}` }]] },
  });
  const prices = await offerPrices(p, en);
  if (!prices) throw new Error("Esse pacote não tem preço de promoção menor (Vendas → Promoção): o 2º toque não sai para ele.");
  await storeSet(OFFER(as.id, p.id), String(Date.now() + OFFER_S * 1000));
  await telegram(token, "sendMessage", {
    chat_id: as.telegram_id,
    text: `🧪 Teste do 2º toque (20 h depois):\n\n${fill(en ? config.secondEn : config.secondPt, as, { pacote: title, ...prices }, en)}`,
    reply_markup: { inline_keyboard: [[{ text: en ? `🔥 I want it for ${prices.por}` : `🔥 Quero por ${prices.por}`, callback_data: `buy:${p.id}` }]] },
  });
}
