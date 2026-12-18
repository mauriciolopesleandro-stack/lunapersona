// 27/11/2026: cartao para fas de fora do Brasil pelo Tribute (@tribute no Telegram).
// O Tribute cobra (cartao de qualquer pais, Apple Pay, Google Pay, cripto), coloca
// o fa no canal VIP e renova todo mes sozinho; o bot so mostra o link da assinatura.
// O link fica guardado por persona (luna:cartao-link -> cleuza:... via personaKey).
import { storeConfigured, storeDelete, storeGet, storeIncr, storeSet } from "./_store.js";
import { telegram } from "./_telegram.js";

const KEY = "luna:cartao-link";
const PRICE_KEY = "luna:cartao-preco";
const DEFAULT_PRICE = "$6.99/month";

export type SalesButton = { text: string; callback_data?: string; url?: string };

export async function cardLink(): Promise<string | null> {
  const raw = await storeGet(KEY).catch(() => null);
  return raw && /^https:\/\/t\.me\/[A-Za-z0-9_/?=&.-]+$/.test(raw) ? raw : null;
}

export async function cardPrice(): Promise<string> {
  return ((await storeGet(PRICE_KEY).catch(() => null)) ?? "").trim() || DEFAULT_PRICE;
}

export async function setCardLink(link: string | null, price?: string | null): Promise<void> {
  const clean = (link ?? "").trim();
  if (typeof price === "string") {
    const p = price.trim().slice(0, 24);
    if (p) await storeSet(PRICE_KEY, p);
    else await storeDelete(PRICE_KEY);
  }
  if (!clean) return storeDelete(KEY);
  if (!/^https:\/\/t\.me\/[A-Za-z0-9_/?=&.-]+$/.test(clean) || clean.length > 200) {
    throw new Error("Cole o link do Tribute no formato https://t.me/tribute/app?startapp=...");
  }
  await storeSet(KEY, clean);
}

// 04/12: Fanvue (cartao de qualquer pais; o fa assina o perfil da Cleuza la e ve o
// conteudo la). Sem link guardado o botao nao aparece (nada muda no bot).
const FANVUE_KEY = "luna:fanvue-link";
const FANVUE_PRICE_KEY = "luna:fanvue-preco";
const FANVUE_DEFAULT_PRICE = "$7.99/month";
const FANVUE_RE = /^https:\/\/(www\.)?fanvue\.com\/[A-Za-z0-9_.-]+(\/?\?[A-Za-z0-9_=&.%-]+)?\/?$/;

export async function fanvueLink(): Promise<string | null> {
  const raw = await storeGet(FANVUE_KEY).catch(() => null);
  return raw && FANVUE_RE.test(raw) ? raw : null;
}

export async function fanvuePrice(): Promise<string> {
  return ((await storeGet(FANVUE_PRICE_KEY).catch(() => null)) ?? "").trim() || FANVUE_DEFAULT_PRICE;
}

export async function setFanvueLink(link: string | null, price?: string | null): Promise<void> {
  const clean = (link ?? "").trim();
  if (typeof price === "string") {
    const p = price.trim().slice(0, 24);
    if (p) await storeSet(FANVUE_PRICE_KEY, p);
    else await storeDelete(FANVUE_PRICE_KEY);
  }
  if (!clean) return storeDelete(FANVUE_KEY);
  if (!FANVUE_RE.test(clean) || clean.length > 200) throw new Error("Cole o link do perfil da Fanvue no formato https://www.fanvue.com/cleuzacoroa");
  await storeSet(FANVUE_KEY, clean);
}

export async function fanvueRow(): Promise<SalesButton[] | null> {
  const link = await fanvueLink();
  return link ? [{ text: `💳 Pay by card (Fanvue) — ${await fanvuePrice()} 🔥`, url: link }] : null;
}

// 10/12: Privacy (brasileiros: cartao ou Pix dentro da Privacy, assinatura mensal).
// O Pix do bot quase nao fecha (2 de 90 fas); a Privacy entra como 2a opcao.
// Sem link guardado (luna:privacy-link via personaKey) o botao nao aparece.
const PRIVACY_KEY = "luna:privacy-link";
const PRIVACY_PRICE_KEY = "luna:privacy-preco";
const PRIVACY_DEFAULT_PRICE = "R$ 19,90/mês";
const PRIVACY_RE = /^https:\/\/(www\.)?privacy\.com\.br\/(profile\/)?[A-Za-z0-9_.-]+\/?$/;

export async function privacyLink(): Promise<string | null> {
  const raw = await storeGet(PRIVACY_KEY).catch(() => null);
  return raw && PRIVACY_RE.test(raw) ? raw : null;
}

export async function privacyRow(): Promise<SalesButton[] | null> {
  const link = await privacyLink();
  if (!link) return null;
  const price = ((await storeGet(PRIVACY_PRICE_KEY).catch(() => null)) ?? "").trim() || PRIVACY_DEFAULT_PRICE;
  return [{ text: `💳 Cartão ou Pix pela Privacy — ${price} 🔥`, url: link }];
}

// 18/12: botao do menu (brasileiros), embaixo dos pacotes
export async function privacyMenuRow(): Promise<SalesButton[] | null> {
  const link = await privacyLink();
  if (!link) return null;
  const price = ((await storeGet(PRIVACY_PRICE_KEY).catch(() => null)) ?? "").trim() || PRIVACY_DEFAULT_PRICE;
  // curto para caber inteiro no botao do celular
  return [{ text: `💳 Conheça a Privacy ${price.replace(/\/m[eê]s$/i, "").trim()}`, url: link }];
}

// 30/11: avulsos no cartao. Cada pacote pode ter o proprio link do Tribute
// (produto digital: o Tribute cobra e entrega os arquivos do pacote).
// 01/12: o Tribute tambem da link web (https://web.tribute.tg/p/XXX)
const LINK_RE = /^https:\/\/(t\.me|web\.tribute\.tg)\/[A-Za-z0-9_/?=&.-]+$/;
const prodKey = (id: string) => `luna:cartao-pacote:${id}`;
export interface CardProduct {
  link: string;
  price: string;
}

export async function cardProduct(id: string): Promise<CardProduct | null> {
  try {
    const raw = JSON.parse((await storeGet(prodKey(id))) ?? "null");
    return raw && typeof raw.link === "string" && LINK_RE.test(raw.link) ? { link: raw.link, price: String(raw.price ?? "") } : null;
  } catch {
    return null;
  }
}

export async function cardProducts(ids: string[]): Promise<Record<string, CardProduct>> {
  const out: Record<string, CardProduct> = {};
  await Promise.all(
    ids.map(async (id) => {
      const c = await cardProduct(id).catch(() => null);
      if (c) out[id] = c;
    }),
  );
  return out;
}

export async function setCardProduct(id: string, link: string | null, price: string | null): Promise<void> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Pacote inválido.");
  const clean = (link ?? "").trim();
  if (!clean) return storeDelete(prodKey(id));
  if (!LINK_RE.test(clean) || clean.length > 200) throw new Error("Cole o link do Tribute (https://t.me/tribute/app?startapp=... ou https://web.tribute.tg/p/...)");
  await storeSet(prodKey(id), JSON.stringify({ link: clean, price: (price ?? "").trim().slice(0, 24) }));
}

// 01/12: chamada do cartao para os gringos: todos os pacotes com cartao (mais
// barato primeiro), o VIP e, por fim, "outras formas" (estrelas/cripto) do mais barato
export async function cardOfferRows(): Promise<SalesButton[][]> {
  const { productsForSale } = await import("./_sales_bot.js");
  const { packLabels } = await import("./_sales_lang.js");
  const products = (await productsForSale()).filter((p) => p.billing !== "mensal");
  const labels = await packLabels(products, "en");
  const own = await cardProducts(products.map((p) => p.id));
  const rows: SalesButton[][] = products
    .map((p, i) => ({ p, i, c: own[p.id] }))
    .filter((x) => x.c)
    .sort((a, b) => a.p.price_cents - b.p.price_cents)
    .map((x) => [{ text: `💳 ${labels[x.i].split(" — ")[0]} — ${x.c.price}`.trim(), url: x.c.link }]);
  const link = await cardLink();
  if (link) rows.push([{ text: `💳 VIP channel — ${await cardPrice()} 🔥`, url: link }]);
  const cheapest = [...products].sort((a, b) => a.price_cents - b.price_cents)[0];
  if (cheapest) rows.push([{ text: "⭐ Pay with Telegram Stars (Apple Pay / Google Pay / UPI)", callback_data: `buy:${cheapest.id}` }]);
  // 07/12: Fanvue em primeiro
  const fv = await fanvueRow();
  if (fv) rows.unshift(fv);
  return rows;
}

// 01/12: chamada do cartao para os brasileiros: cada pacote com Pix e, logo
// abaixo, o cartao de credito (Tribute, discreto)
export async function cardOfferRowsBr(): Promise<SalesButton[][]> {
  const { productsForSale, productLabel } = await import("./_sales_bot.js");
  const products = (await productsForSale()).filter((p) => p.billing !== "mensal").sort((a, b) => a.price_cents - b.price_cents);
  const own = await cardProducts(products.map((p) => p.id));
  const rows: SalesButton[][] = [];
  for (const p of products) {
    rows.push([{ text: `🇧🇷 Pix — ${productLabel(p)}`, callback_data: `pix:${p.id}` }]);
    if (own[p.id]) rows.push([{ text: `💳 Cartão de crédito — ${p.title}`, url: own[p.id].link }]);
  }
  const pv = await privacyRow().catch(() => null);
  if (pv) rows.push(pv);
  return rows;
}

// botao do cartao (so para quem e de fora do Brasil). Com o pacote escolhido:
// primeiro o cartao daquele pacote (se tiver link), depois o VIP por assinatura.
export async function cardRows(product?: { id: string } | null): Promise<SalesButton[][]> {
  // 05/12: a Fanvue saiu daqui e vai embaixo das estrelas (abroadRows / buyButtons)
  const rows: SalesButton[][] = [];
  const own = product ? await cardProduct(product.id).catch(() => null) : null;
  if (own) rows.push([{ text: `💳 Pay with card${own.price ? ` — ${own.price}` : ""} 🔥`, url: own.link }]);
  const link = await cardLink();
  if (link) rows.push([{ text: `💳 Pay with card — VIP ${await cardPrice()} 🔥`, url: link }]);
  return rows;
}

// 27/11: cada passo da compra vai com uma foto da previa e uma chamada curta
// (gira entre as previas; sem previa nao manda nada)
const STEP_TEXT = {
  pt: "{nome}, ótima escolha 😏 Olha só um pedacinho do que te espera… paga aqui embaixo que eu te mando tudinho 🔥",
  en: "{nome}, great choice 😏 Here's a little taste of what's waiting for you… pay below and it's all yours 🔥",
};
export async function sendStepPhoto(token: string, chatId: number, firstName: string | null, foreign: boolean): Promise<void> {
  const { previews } = await import("./_sales_cta.js");
  const list = await previews();
  if (!list.length) return;
  const turn = storeConfigured() ? await storeIncr("luna:cta-passo-giro").catch(() => Date.now()) : Date.now();
  const p = list[Math.abs(turn) % list.length];
  const name = (firstName ?? "").trim().split(/\s+/)[0] || (foreign ? "babe" : "amor");
  const caption = (foreign ? STEP_TEXT.en : STEP_TEXT.pt).split("{nome}").join(name);
  await telegram(token, p.kind === "video" ? "sendVideo" : "sendPhoto", {
    chat_id: chatId,
    [p.kind === "video" ? "video" : "photo"]: p.file_id,
    caption,
    protect_content: true,
  }).catch(() => undefined);
}
