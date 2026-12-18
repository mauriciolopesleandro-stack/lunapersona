import { storeConfigured, storeDelete, storeGet, storeSet, storeSetIfAbsent } from "./_store.js";
import { dbSelect } from "./_supabase.js";
import { telegram, telegramConfig } from "./_telegram.js";
import type { FanRow, ProductRow } from "./_sales_bot.js";

// Order bump e upsell (pedido de 05/12/2026, ideias do curso "nicho hot"), cada um
// com interruptor em Vendas -> "Order bump e upsell" (desligados por padrao):
//
//   order bump  o fa toca no Ensaio (ou no Album) pelo menu: antes de cobrar, a
//               pergunta "leva tambem o Album (ou o Ensaio) por so + R$ 4,90?"
//               (fora do Brasil: + 75 estrelas). Sim: um pagamento so, do pacote
//               escolhido com o valor somado; pago, chega o pacote e o outro junto.
//   upsell      pagou o Ensaio ou o Album (sem VIP ativo): "entra no VIP com
//               desconto so nos proximos 10 minutos" - o preco da Promocao do VIP
//               vale so para ele por 10 min (mesma oferta individual do
//               "Recuperar pagamento", _sales_recover.ts).

const KEY = "luna:bump-upsell";
export const BUMP_CENTS = 490;
export const BUMP_STARS = 75;
const UPSELL_S = 10 * 60;
const BUMP_TTL_S = 3 * 86400;
// 07/12: no VIP (que ja leva todos os pacotes) o extra e o "Bonus surpresa": um
// pacote escondido (slug bonus-vip, desligado no menu e fora do VIP) com fotos e
// videos que nao estao em nenhum pacote; o preco dele e o valor do extra.
export const BONUS_SLUG = "bonus-vip";
export const BONUS_STARS = 105;
// 07/12: video de biquini que vai junto da oferta do Bonus (deixa curioso); file_id do bot de vendas
export const BONUS_TEASER_KEY = "luna:bonus-teaser";
const BUMP = (fanId: string, productId: string) => `luna:bump:${fanId}:${productId}`;

export interface BumpConfig {
  bump: boolean;
  upsell: boolean;
}

export async function bumpConfig(): Promise<BumpConfig> {
  if (!storeConfigured()) return { bump: false, upsell: false };
  try {
    const saved = JSON.parse((await storeGet(KEY)) ?? "null");
    return { bump: Boolean(saved?.bump), upsell: Boolean(saved?.upsell) };
  } catch {
    return { bump: false, upsell: false };
  }
}

export async function saveBumpConfig(raw: Record<string, unknown>): Promise<BumpConfig> {
  const config = { bump: Boolean(raw.bump), upsell: Boolean(raw.upsell) };
  await storeSet(KEY, JSON.stringify(config));
  return config;
}

// o "par" do pacote: Ensaio <-> Album (avulsos e ativos)
async function partnerOf(product: Pick<ProductRow, "id" | "kind">): Promise<ProductRow | null> {
  if (product.kind === "vip") {
    const [bonus] = await dbSelect<ProductRow>("sales_products", `select=*&slug=eq.${BONUS_SLUG}&limit=1`).catch(() => [] as ProductRow[]);
    if (!bonus) return null;
    // sem fotos no bonus: nao oferece
    const media = await dbSelect<{ media_id: string }>("sales_product_media", `select=media_id&product_id=eq.${bonus.id}&limit=1`).catch(() => []);
    return media.length ? bonus : null;
  }
  const want = product.kind === "ensaio" ? "album" : product.kind === "album" ? "ensaio" : null;
  if (!want) return null;
  const [p] = await dbSelect<ProductRow>("sales_products", `select=*&kind=eq.${want}&active=eq.true&billing=eq.avulso&order=position.asc&limit=1`).catch(() => [] as ProductRow[]);
  return p ?? null;
}

async function title(product: ProductRow, en: boolean): Promise<string> {
  if (product.slug === BONUS_SLUG) return en ? "Surprise Bonus" : product.title;
  if (!en) return product.title;
  const { titleEn } = await import("./_sales_lang.js");
  const { ctaConfig } = await import("./_sales_cta.js");
  return titleEn(product, (await ctaConfig()).titlesEn);
}

// valor do extra: o preco do Bonus surpresa no VIP; nos outros, o fixo de R$ 4,90
const extraCents = (sold: ProductRow, partner: ProductRow) => (sold.kind === "vip" ? partner.price_cents : BUMP_CENTS);
const extraStars = (sold: ProductRow) => (sold.kind === "vip" ? BONUS_STARS : BUMP_STARS);

async function starsOf(product: ProductRow): Promise<number | null> {
  const { starsConfig, starsPrice } = await import("./_sales_stars.js");
  return starsPrice(product, await starsConfig());
}

// Pergunta do order bump antes de cobrar. Devolve true quando perguntou (o
// pagamento espera a resposta); false = segue o pagamento normal.
export async function askBump(token: string, fan: FanRow, sold: ProductRow, chatId: number, foreign: boolean): Promise<boolean> {
  if (!(await bumpConfig()).bump) return false;
  const partner = await partnerOf(sold);
  if (!partner || partner.id === sold.id) return false;
  const { price } = await import("./_sales_bot.js");
  const mine = await title(sold, foreign);
  const other = await title(partner, foreign);
  let yes: string;
  let no: string;
  let text: string;
  const plus = extraCents(sold, partner);
  const plusStars = extraStars(sold);
  if (sold.kind === "vip") {
    if (foreign) {
      const stars = await starsOf(sold);
      if (!stars) return false;
      text = `🎉🎁 YOUR PURCHASE WON A PRIZE! 🏆

Add my ${other}: photos and videos that are in NO pack and NOT in the channel, only for whoever takes them now 😏🔥

All of it for just ⭐ ${plusStars} more 👇`;
      // 18/12: "No thanks — 65" parecia recusar o pacote; agora diz o que leva
      yes = `✅ YES, add the Bonus — ⭐ ${stars + plusStars}`;
      no = `Just the ${mine} — ⭐ ${stars}`;
    } else {
      text = `🎉🎁 SUA COMPRA FOI PREMIADA! 🏆

Leva junto o meu ${other}: fotos e vídeos que não estão em nenhum pacote nem no canal, só pra quem pegar agora 😏🔥

Tudo isso por só + ${price(plus)} 👇`;
      // 18/12: "NÃO QUERO — R$ 4,99" parecia "não quero pagar 4,99"; agora diz o que leva
      yes = `✅ QUERO O BÔNUS — ${price(sold.price_cents + plus)}`;
      no = `Só o ${mine} — ${price(sold.price_cents)}`;
    }
  } else if (foreign) {
    const stars = await starsOf(sold);
    if (!stars) return false;
    text = `Before you pay… want my ${other} too for just ⭐ ${BUMP_STARS} more? 🔥\nIt's the best deal I have today 😏`;
    yes = `🔥 Yes! ${mine} + ${other} — ⭐ ${stars + BUMP_STARS}`;
    no = `Only ${mine} — ⭐ ${stars}`;
  } else {
    text = `Antes de pagar… quer levar também o ${other} por só + ${price(BUMP_CENTS)}? 🔥\nÉ a melhor oferta que eu tenho hoje 😏`;
    yes = `🔥 Quero! ${mine} + ${other} — ${price(sold.price_cents + BUMP_CENTS)}`;
    no = `Só o ${mine} — ${price(sold.price_cents)}`;
  }
  const reply_markup = { inline_keyboard: [[{ text: yes.slice(0, 64), callback_data: `bump:${sold.id}:y` }], [{ text: no.slice(0, 64), callback_data: `bump:${sold.id}:n` }]] };
  const teaser = sold.kind === "vip" ? await bonusTeaser() : null;
  if (teaser) {
    const sent = await telegram(token, teaser.kind === "video" ? "sendVideo" : "sendPhoto", { chat_id: chatId, [teaser.kind]: teaser.file_id, caption: text, protect_content: true, reply_markup })
      .then(() => true)
      .catch(() => false);
    if (sent) return true;
  }
  await telegram(token, "sendMessage", { chat_id: chatId, text, reply_markup });
  return true;
}

async function bonusTeaser(): Promise<{ file_id: string; kind: "video" | "photo" } | null> {
  try {
    const t = JSON.parse((await storeGet(BONUS_TEASER_KEY)) ?? "null");
    return t && typeof t.file_id === "string" && (t.kind === "video" || t.kind === "photo") ? t : null;
  } catch {
    return null;
  }
}

// Disse sim: o pacote escolhido com o valor somado (Pix e estrelas) e a marca
// para entregar o outro junto quando pagar.
export async function bumpedProduct<T extends ProductRow>(fan: FanRow, sold: T): Promise<T> {
  const partner = await partnerOf(sold);
  if (!partner) return sold;
  const stars = await starsOf(sold);
  const cents = sold.price_cents + extraCents(sold, partner);
  const total = stars ? stars + extraStars(sold) : null;
  await storeSet(BUMP(fan.id, sold.id), JSON.stringify({ partner: partner.id, cents, stars: total, until: Date.now() + BUMP_TTL_S * 1000 }));
  return { ...sold, price_cents: cents, regular_cents: undefined, bump: true, ...(total ? { fixed_stars: total } : {}), title: `${sold.title} + ${partner.title}`.slice(0, 120) };
}

export async function grantUpsellOffer(fanId: string, productId: string): Promise<void> {
  const { grantOffer } = await import("./_sales_recover.js");
  await grantOffer(fanId, productId, UPSELL_S);
}

// Depois de entregar um pacote pago: o par do order bump (se ele pagou o valor
// somado) e o upsell do VIP. Nunca derruba a entrega.
export async function afterDelivery(
  token: string,
  order: { id: string; fan_id: string; product_id: string; amount_cents: number; gateway?: string | null },
  fan: FanRow,
  product: ProductRow
): Promise<void> {
  const { GIFT_GATEWAY, giftToFan, activeVip } = await import("./_sales_pay.js");
  if (order.gateway === GIFT_GATEWAY) return;
  const stars = order.gateway === "estrelas";
  // order bump: o valor pago bate com o valor somado guardado
  try {
    const raw = await storeGet(BUMP(fan.id, product.id));
    const saved = raw ? (JSON.parse(raw) as { partner: string; cents: number; stars: number | null; until: number }) : null;
    if (saved && saved.until > Date.now() && order.amount_cents === (stars ? saved.stars : saved.cents)) {
      // uma vez por pedido (aviso repetido nao entrega duas vezes)
      if (await storeSetIfAbsent(`luna:bump-entregue:${order.id}`, "1", 30 * 86400)) {
        await storeDelete(BUMP(fan.id, product.id)).catch(() => undefined);
        const [partner] = await dbSelect<ProductRow>("sales_products", `select=*&id=eq.${saved.partner}`);
        if (partner) await giftToFan(partner, fan, token);
      }
    }
  } catch {
    /* o par falhou: o administrador ve o pedido em Vendas */
  }
  // upsell do VIP
  try {
    if (product.kind === "vip" || !(await bumpConfig()).upsell) return;
    if (await activeVip(fan.id)) return;
    const [vip] = await dbSelect<ProductRow>("sales_products", "select=*&kind=eq.vip&billing=eq.avulso&active=eq.true&order=position.asc&limit=1");
    if (!vip) return;
    if (!(await storeSetIfAbsent(`luna:upsell:${fan.id}`, order.id, 86400))) return; // no maximo 1 por dia
    await sendUpsell(token, fan, vip, stars);
  } catch {
    /* sem upsell */
  }
}

async function sendUpsell(token: string, fan: FanRow, vip: ProductRow, foreign: boolean): Promise<boolean> {
  const { offerPricesFor } = await import("./_sales_recover.js");
  const prices = await offerPricesFor(vip, foreign);
  if (!prices) return false;
  await grantUpsellOffer(fan.id, vip.id);
  const name = (fan.first_name ?? "").trim().split(/\s+/)[0] || (foreign ? "babe" : "amor");
  await telegram(token, "sendMessage", {
    chat_id: fan.telegram_id,
    text: foreign
      ? `Did you like it, ${name}? 😏 Come into my VIP with everything: videos, photos and my daily routine.\n\nOnly for the next 10 minutes: ${prices.de} → ${prices.por} ⏳`
      : `Gostou, ${name}? 😏 Entra no meu VIP com tudo: vídeos, fotos e a minha rotina todo dia.\n\nSó nos próximos 10 minutos: de ${prices.de} por ${prices.por} ⏳`,
    reply_markup: { inline_keyboard: [[{ text: foreign ? `💎 Join the VIP for ${prices.por}` : `💎 Quero o VIP por ${prices.por}`, callback_data: `buy:${vip.id}` }]] },
  });
  return true;
}

// "Testar em mim": a pergunta do order bump (Ensaio) e o upsell, no Telegram do administrador
export async function bumpTest(token: string, admin: FanRow, en: boolean): Promise<string[]> {
  const notes: string[] = [];
  const [ensaio] = await dbSelect<ProductRow>("sales_products", "select=*&kind=eq.ensaio&active=eq.true&order=position.asc&limit=1");
  const [vip] = await dbSelect<ProductRow>("sales_products", "select=*&kind=eq.vip&billing=eq.avulso&active=eq.true&order=position.asc&limit=1");
  const chat = admin.telegram_id;
  await telegram(token, "sendMessage", { chat_id: chat, text: "🧪 Teste do order bump (aparece quando o fã toca no Ensaio pelo menu):" });
  const saved = await bumpConfig();
  // a pergunta sai mesmo com o interruptor desligado
  await storeSet(KEY, JSON.stringify({ ...saved, bump: true }));
  try {
    if (!ensaio || !(await askBump(token, admin, ensaio, chat, en))) notes.push("order bump: sem Ensaio ou Álbum ativo");
  } finally {
    await storeSet(KEY, JSON.stringify(saved));
  }
  await telegram(token, "sendMessage", { chat_id: chat, text: "🧪 Teste do upsell (chega logo depois que o fã paga o Ensaio ou o Álbum):" });
  if (!vip || !(await sendUpsell(token, admin, vip, en))) notes.push("upsell: o VIP não tem preço de promoção menor (Vendas → Promoção)");
  void telegramConfig;
  return notes;
}
