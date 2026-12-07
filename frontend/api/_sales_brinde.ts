// 29/11/2026: brinde dos 1.000 seguidores. Quem chega no bot e confirma +18 (ou quem
// ja e fa e abre o link t.me/<bot>?start=brinde) recebe uma vez o video de brinde,
// sem borrao, antes dos pacotes. O video fica guardado por persona (luna:brinde ->
// cleuza:brinde via personaKey); tirar o brinde no estudio desliga tudo.
import { storeConfigured, storeDelete, storeGet, storeSet, storeSetIfAbsent } from "./_store.js";
import { telegram } from "./_telegram.js";
import type { FanLang } from "./_sales_lang.js";

const KEY = "luna:brinde";
const GOT_TTL = 365 * 86400;

export interface Brinde {
  file_id: string;
  kind: "photo" | "video";
  at: string;
  until?: string | null; // 29/11: valido ate (ISO); depois disso o brinde some sozinho
}

export async function brinde(): Promise<Brinde | null> {
  if (!storeConfigured()) return null;
  try {
    const b = JSON.parse((await storeGet(KEY)) ?? "null");
    if (!b || typeof b.file_id !== "string") return null;
    if (b.until && Date.now() > Date.parse(b.until)) return null; // passou do prazo
    return b as Brinde;
  } catch {
    return null;
  }
}

// prazo do brinde que ja esta guardado (sem subir o video de novo)
export async function setBrindeUntil(until: string | null): Promise<Brinde | null> {
  const raw = JSON.parse((await storeGet(KEY).catch(() => null)) ?? "null");
  if (!raw || typeof raw.file_id !== "string") return null;
  if (until && Number.isNaN(Date.parse(until))) throw new Error("Data inválida.");
  const b: Brinde = { ...raw, until: until || null };
  await storeSet(KEY, JSON.stringify(b));
  return b;
}

export async function setBrinde(b: Brinde | null): Promise<void> {
  if (!b) return storeDelete(KEY);
  await storeSet(KEY, JSON.stringify(b));
}

// o administrador testa de novo depois do /zerar
export async function forgetBrinde(fanId: string): Promise<void> {
  await storeDelete(`luna:brinde-recebeu:${fanId}`).catch(() => undefined);
}

// 07/12: brinde de boas-vindas para todo fa novo (sem prazo); os precos so aparecem
// quando ele toca em "Quero ver mais" (callback "more" em _sales_bot.ts). Antes os
// pacotes vinham logo depois da idade e 56% bloqueava o bot em poucos minutos.
const TEXT = {
  pt: "🎁 {nome}, um presentinho de boas-vindas… sem borrão, só pra você 😏🔥\n\nGostou? Tem muito mais guardado aqui 👇",
  en: "🎁 {nome}, a little welcome gift… no blur, just for you 😏🔥\n\nLike it? There's much more waiting for you 👇",
};
const MORE = { pt: "🔥 Quero ver mais", en: "🔥 Show me more" };

// manda o brinde uma vez por fa; true se mandou
export async function sendBrinde(token: string, chatId: number, fan: { id: string; first_name: string | null }, lang: FanLang): Promise<boolean> {
  const b = await brinde();
  if (!b) return false;
  if (!(await storeSetIfAbsent(`luna:brinde-recebeu:${fan.id}`, "1", GOT_TTL).catch(() => false))) return false;
  const en = lang === "en";
  let sent = true;
  const name = (fan.first_name ?? "").trim().split(/\s+/)[0] || (en ? "babe" : "amor");
  await telegram(token, b.kind === "video" ? "sendVideo" : "sendPhoto", {
    chat_id: chatId,
    [b.kind === "video" ? "video" : "photo"]: b.file_id,
    caption: (en ? TEXT.en : TEXT.pt).split("{nome}").join(name),
    protect_content: true,
    reply_markup: { inline_keyboard: [[{ text: en ? MORE.en : MORE.pt, callback_data: "more" }]] },
  }).catch(async () => {
    await forgetBrinde(fan.id);
    sent = false;
  });
  return sent;
}
