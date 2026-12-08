import type { IncomingMessage, ServerResponse } from "http";
import { flagProblem, normalizeFlags } from "./_flags.js";
import { coverage, nextSlot } from "./_metas.js";
import { isAuthenticated } from "./_auth.js";
import { AiError, adultNote, askAi, personaPrompt, styleGuide, type Mode } from "./_assistant.js";
import { personaId, personaText } from "./_persona.js";
import { audit, dbDelete, dbInsert, dbInsertIgnoringDuplicates, dbSelect, dbUpdate, dbUpdateWhere, storageUploadUrl, supabaseConfigured } from "./_supabase.js";
import { UPLOAD_BUCKET } from "./_posts.js";
import { creditsFor } from "./_photo_blocks.js";
import { danceCaption } from "./_outfits.js";
import { OUTFIT_REF, outfitList } from "./_outfit_list.js";
import { randomUUID } from "crypto";

// /api/studio?r=plans - planejamento feito pelo chat (parte A do fluxo).
// O estudio monta a grade (dias x quantidades x horarios padrao); a IA so
// preenche o criativo de cada item (prompt simples para a Naiaflow, legenda,
// hashtags), 20 por vez, para caber no tempo da funcao. O administrador revisa,
// ve a estimativa de creditos e aprova: os itens vao para a fila da automacao
// local (parte B), que gera, cria a publicacao e manda para o bot do Telegram.
//
// GET -> { plans: [{ ...plan, items }] }
// POST { action }:
//   generate { start, end, perDay, theme?, tiktokReuse? } -> cria o plano (grade)
//   fill { plan_id }            -> a IA escreve os proximos itens vazios
//   update-item { id, prompt?, caption?, hashtags?, scheduled_at? }
//   remove-item { id }
//   approve { plan_id }         -> itens vao para a fila (na_fila)
//   cancel { plan_id }          -> itens que ainda nao foram gerados sao cancelados
//   quick { slots (ou slot), photos?, prompt, caption?, hashtags?, scheduled_at } -> foto avulsa
//                               da Conversa: ja na fila do robo; com varios destinos
//                               a foto sai uma vez so e os outros a reaproveitam;
//                               photos 2-10 = carrossel no Feed/TikTok (Stories leva a 1a)

const TZ_OFFSET = "-03:00"; // horario de Brasilia (sem horario de verao desde 2019)
const MAX_DAYS = 92; // trimestre
const MAX_ITEMS = 400;
// lotes pequenos: com 20 itens a resposta passava do limite e a IA devolvia vazio (30/10)
const FILL_BATCH = 6;
// creditos da Naiaflow (estimativa): foto 1; Reels 1 (a foto; o video com zoom
// e montado no PC, de graca)
const CREDITS = { image: 1, video: 1 };

type SlotKey = "feed" | "stories" | "reels" | "tiktok" | "telegram18";
const SLOTS: Record<SlotKey, { network: "instagram" | "tiktok" | "telegram"; format: string; kind: "image" | "video"; adult: boolean; times: string[]; label: string }> = {
  feed: { network: "instagram", format: "Feed", kind: "image", adult: false, times: ["12:00", "19:00", "15:30", "21:00", "10:00"], label: "Instagram Feed" },
  stories: { network: "instagram", format: "Stories", kind: "image", adult: false, times: ["09:00", "13:00", "17:00", "21:30", "11:00", "15:00", "19:30", "23:00"], label: "Instagram Stories" },
  reels: { network: "instagram", format: "Reels", kind: "video", adult: false, times: ["18:00", "20:30", "14:00"], label: "Instagram Reels" },
  tiktok: { network: "tiktok", format: "Foto", kind: "image", adult: false, times: ["20:00", "13:30", "17:30"], label: "TikTok" },
  telegram18: { network: "telegram", format: "Canal", kind: "image", adult: true, times: ["22:00", "23:30", "21:00"], label: "Telegram +18" },
};

export class Problem extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

// video longo +18: trechos de 5 s (o tamanho em que a luna se perde menos no
// Copiar movimento); o ultimo comeca 5 s antes do fim e a emenda tira a sobra
export const LONG_SEGMENT = 5;
export const LONG_MAX_SECONDS = 300;
export const longSegments = (duration: number) => Math.max(1, Math.ceil(duration / LONG_SEGMENT - 0.02));

interface PlanRow {
  id: string;
  title: string;
  request: Record<string, unknown>;
  status: "rascunho" | "aprovado" | "cancelado";
  approved_at: string | null;
  created_at: string;
}

interface ItemRow {
  id: string;
  plan_id: string;
  position: number;
  scheduled_at: string;
  network: string;
  format: string;
  kind: "image" | "video";
  adult: boolean;
  prompt: string;
  caption: string;
  hashtags: string[];
  source_item_id: string | null;
  status: string;
  attempts: number;
  post_id: string | null;
  note: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function uuid(v: unknown): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new Problem(400, "Identificador inválido.");
  return v;
}

function days(start: string, end: string): string[] {
  if (!DAY.test(start) || !DAY.test(end)) throw new Problem(400, "Escolha a data de início e de fim.");
  const out: string[] = [];
  for (let d = new Date(`${start}T12:00:00Z`); d <= new Date(`${end}T12:00:00Z`); d = new Date(d.getTime() + 86400_000)) {
    out.push(d.toISOString().slice(0, 10));
    if (out.length > MAX_DAYS) throw new Problem(400, `No máximo ${MAX_DAYS} dias por plano (um trimestre).`);
  }
  if (!out.length) throw new Problem(400, "A data de fim vem antes do início.");
  return out;
}

// Proporcao gerada na Naiaflow: o Feed sai quadrado (foto propria); Stories,
// TikTok, +18 e a foto do Reels saem em 9:16 e podem compartilhar a mesma foto.
export function aspectOf(format: string): "quadrado" | "vertical" {
  return format === "Feed" ? "quadrado" : "vertical";
}

// Grade do plano: cada dia, cada destino, na quantidade pedida, nos horarios padrao.
// TikTok reaproveita a foto vertical dos Stories do mesmo dia (sem Stories, a do Feed).
export function buildSlots(start: string, end: string, perDay: Partial<Record<SlotKey, number>>, tiktokReuse: boolean) {
  const list = days(start, end);
  const counts = Object.fromEntries(
    (Object.keys(SLOTS) as SlotKey[]).map((k) => {
      const n = Number(perDay[k] ?? 0);
      if (!Number.isInteger(n) || n < 0 || n > SLOTS[k].times.length) throw new Problem(400, `${SLOTS[k].label}: de 0 a ${SLOTS[k].times.length} por dia.`);
      return [k, n];
    })
  ) as Record<SlotKey, number>;
  const slots: { key: SlotKey; day: string; scheduled_at: string; reuseOf: number | null }[] = [];
  for (const day of list) {
    const storiesIndex: number[] = [];
    const feedIndex: number[] = [];
    for (const key of Object.keys(SLOTS) as SlotKey[]) {
      for (let i = 0; i < counts[key]; i++) {
        const time = [...SLOTS[key].times].slice(0, counts[key]).sort()[i];
        let reuseOf: number | null = null;
        // TikTok usa a foto vertical dos Stories; sem Stories no dia, a do Feed
        const source = storiesIndex[i] ?? feedIndex[i];
        if (key === "tiktok" && tiktokReuse && source !== undefined) reuseOf = source;
        slots.push({ key, day, scheduled_at: `${day}T${time}:00${TZ_OFFSET}`, reuseOf });
        if (key === "stories") storiesIndex.push(slots.length - 1);
        if (key === "feed") feedIndex.push(slots.length - 1);
      }
    }
  }
  if (!slots.length) throw new Problem(400, "Escolha pelo menos uma publicação por dia.");
  if (slots.length > MAX_ITEMS) throw new Problem(400, `O plano passou de ${MAX_ITEMS} publicações: diminua o período ou as quantidades.`);
  return slots;
}

function credits(items: Pick<ItemRow, "kind" | "source_item_id" | "status">[]) {
  const live = items.filter((i) => i.status !== "cancelado" && !i.source_item_id);
  return {
    images: live.filter((i) => i.kind === "image").length,
    videos: live.filter((i) => i.kind === "video").length,
    credits: live.reduce((s, i) => s + CREDITS[i.kind], 0),
  };
}

function weekday(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
}

function parseJson(text: string): { items?: { i?: number; prompt?: string; caption?: string; hashtags?: unknown }[] } {
  const clean = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(clean);
  } catch {
    const start = clean.indexOf("{");
    const end = clean.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
    throw new Problem(502, "A IA não devolveu o plano no formato certo. Tente de novo.");
  }
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((t) => `#${String(t).replace(/^#+/, "").replace(/\s+/g, "")}`).filter((t) => t.length > 1 && !/papai/i.test(t)))].slice(0, 5);
}

// A IA escreve o criativo de um lote de itens do mesmo modo (redes ou +18).
async function writeBatch(mode: Mode, plan: PlanRow, batch: ItemRow[]): Promise<number> {
  const theme = typeof plan.request.theme === "string" && plan.request.theme.trim() ? plan.request.theme.trim() : "livre, variado, cenários reais do Brasil";
  const system = [
    personaPrompt(),
    mode === "adulto" ? adultNote() : styleGuide(),
    'Responda SÓ com JSON no formato {"items":[{"i":0,"prompt":"...","caption":"...","hashtags":["#..."]}]}, um objeto por item pedido, com o mesmo "i".',
  ]
    .filter(Boolean)
    .join("\n\n");
  const user = [
    `Tema do período: ${theme}.`,
    personaText("Para cada publicação abaixo, escreva: prompt (frase simples para a Naiaflow: Luna + roupa + lugar + o que faz + clima), caption (legenda curta) e hashtags (até 5)."),
    "Varie roupas, lugares e momentos entre os itens; nada repetido.",
    ...batch.map((it, i) => `${i}) ${weekday(it.scheduled_at)} · ${SLOTS[(Object.keys(SLOTS) as SlotKey[]).find((k) => SLOTS[k].network === it.network && SLOTS[k].format === it.format)!].label}${it.kind === "video" ? " (foto que vira Reels com zoom leve)" : " (foto)"}`),
  ].join("\n");
  const out = await askAi(mode, [{ role: "system", content: system }, { role: "user", content: user }], { json: true, maxTokens: 6000, timeoutMs: 50_000 });
  const parsed = parseJson(out.text);
  let written = 0;
  for (const r of parsed.items ?? []) {
    const it = batch[Number(r.i)];
    if (!it || typeof r.prompt !== "string" || !r.prompt.trim()) continue;
    await dbUpdateWhere("content_plan_items", `id=eq.${it.id}`, {
      prompt: r.prompt.trim().slice(0, 2000),
      caption: typeof r.caption === "string" ? r.caption.trim().slice(0, 4000) : "",
      hashtags: cleanTags(r.hashtags),
      updated_at: new Date().toISOString(),
    });
    written++;
  }
  return written;
}

async function getPlan(id: string): Promise<PlanRow> {
  const [plan] = await dbSelect<PlanRow>("content_plans", `select=*&id=eq.${uuid(id)}`);
  if (!plan) throw new Problem(404, "Plano não encontrado.");
  return plan;
}

async function itemsOf(planId: string): Promise<ItemRow[]> {
  return dbSelect<ItemRow>("content_plan_items", `select=*&plan_id=eq.${planId}&order=position.asc`);
}

// itens que reaproveitam outro copiam o criativo dele (mesma foto, mesma legenda)
async function syncReused(items: ItemRow[]) {
  for (const it of items.filter((i) => i.source_item_id)) {
    const src = items.find((s) => s.id === it.source_item_id);
    if (src && src.prompt && (it.prompt !== src.prompt || it.caption !== src.caption)) {
      await dbUpdateWhere("content_plan_items", `id=eq.${it.id}`, { prompt: src.prompt, caption: src.caption, hashtags: src.hashtags, updated_at: new Date().toISOString() });
    }
  }
}

// Video longo +18 (pedido de 31/10): o robo corta o video em trechos de 5 s,
// faz o Copiar movimento da luna em cada um e junta tudo com o som original.
// So para o canal +18 / pacotes. Custo: 6 creditos por trecho (5 s + 1 do clone).
export async function queueLongVideo(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const file = typeof body.path === "string" ? body.path : "";
  const tg = tgVideo(body);
  if (!tg && !/^danca\/[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(file)) throw new Problem(400, "Vídeo inválido.");
  const duration = Number(body.duration);
  if (!Number.isFinite(duration) || duration < LONG_SEGMENT) throw new Problem(400, `O vídeo precisa ter pelo menos ${LONG_SEGMENT} segundos.`);
  if (duration > LONG_MAX_SECONDS) throw new Problem(400, `O vídeo pode ter no máximo ${LONG_MAX_SECONDS / 60} minutos (corte antes de mandar).`);
  // so um pedaco do video (02/11): do segundo cut_from, cut_seconds (trechos de 5 s)
  const cut = body.cut_seconds === undefined ? null : { from: Number(body.cut_from ?? 0), seconds: Number(body.cut_seconds) };
  if (cut && (!Number.isInteger(cut.from) || !Number.isInteger(cut.seconds) || cut.from < 0 || cut.seconds < LONG_SEGMENT || cut.seconds % LONG_SEGMENT || cut.from + cut.seconds > duration + 0.05))
    throw new Problem(400, "Pedaço do vídeo inválido.");
  const segments = cut ? cut.seconds / LONG_SEGMENT : longSegments(duration);
  const credits = segments * (LONG_SEGMENT + 1);
  // o estudio mostra o custo e o administrador confirma: o pedido traz o mesmo numero
  if (Number(body.credits) !== credits) throw new Problem(409, `O custo mudou: são ${segments} trechos (${credits} créditos). Confira e confirme de novo.`);
  const outfit = typeof body.outfit === "string" ? body.outfit.trim().slice(0, 60) : "";
  const outfitRef = outfitRefOf(body);
  const adultDest = normalizeFlags({ adultDest: body.adultDest }, 1).adultDest;
  if (adultDest) {
    const problem = flagProblem("telegram", ["Canal"], { adultDest });
    if (problem) throw new Problem(400, problem);
  }
  const auto = body.scheduled_at === "auto" || body.scheduled_at === undefined;
  const when = auto ? Date.now() + 3 * 3600_000 : typeof body.scheduled_at === "string" ? Date.parse(body.scheduled_at) : NaN;
  if (Number.isNaN(when)) throw new Problem(400, "Escolha o horário da publicação.");
  // "auto" com o canal (01/11): o proximo buraco do canal +18, como a foto +18
  const slot = auto && (!adultDest || adultDest.channel !== false) ? await nextSlot("Canal", []) : new Date(when).toISOString();
  const caption = typeof body.caption === "string" ? body.caption.slice(0, 4000) : "";
  const motion = { ...(tg ?? { path: file }), seconds: LONG_SEGMENT, segments, long: true, ...(cut ? { start: cut.from, length: cut.seconds } : {}), ...(outfit ? { outfit } : {}), ...(outfitRef ? { outfit_ref: outfitRef } : {}), sound: "original" as const };
  const plan = await dbInsert<PlanRow>("content_plans", {
    title: `Vídeo longo +18 (${segments} trechos de ${LONG_SEGMENT} s${cut ? `, do ${cut.from} ao ${cut.from + cut.seconds} s` : ""}${outfit ? `, roupa ${outfit}` : outfitRef ? ", roupa da foto" : ""})`,
    request: { source: "chat18-long", slots: ["telegram18"], motion, ...(adultDest ? { adultDest } : {}) },
    status: "aprovado",
    approved_at: new Date().toISOString(),
  });
  const item = await dbInsert<ItemRow>("content_plan_items", {
    plan_id: plan.id,
    position: 0,
    scheduled_at: slot,
    network: "telegram",
    format: "Canal",
    kind: "video",
    adult: true,
    prompt: `Vídeo longo +18 (Copiar movimento em ${segments} trechos${outfit ? `, roupa ${outfit}` : ""})`,
    caption,
    hashtags: [],
    status: "na_fila",
  });
  await audit("video_longo_18", "content_plan_items", item.id, { trechos: segments, creditos: credits, segundos: Math.round(duration), ...(cut ? { pedaco: `${cut.from}-${cut.from + cut.seconds}` } : {}) });
  return { status: 200, body: { item, items: [item], estimate: { images: 0, videos: segments, credits } } };
}

// foto da roupa mandada no pedido (05/11): o robo poe na Roupa da dancinha (gratis)
function outfitRefOf(body: Record<string, unknown>): string {
  if (body.outfit_ref === undefined || body.outfit_ref === "") return "";
  if (typeof body.outfit_ref !== "string" || !OUTFIT_REF.test(body.outfit_ref)) throw new Problem(400, "Foto da roupa inválida.");
  return body.outfit_ref;
}

// video mandado no bot do Telegram: fica la e o robo do PC baixa na hora (a
// Vercel nao tem tempo de baixar e guardar um video de alguns MB)
function tgVideo(body: Record<string, unknown>): { tg_file: string; tg_ext: string } | null {
  if (typeof body.tg_file !== "string") return null;
  if (!/^[\w-]{1,300}$/.test(body.tg_file)) throw new Problem(400, "Vídeo do Telegram inválido.");
  const ext = ["mp4", "mov", "webm"].includes(String(body.tg_ext)) ? String(body.tg_ext) : "mp4";
  return { tg_file: body.tg_file, tg_ext: ext };
}

// Dancinha (Copiar movimento) com o link ou o video enviado: Reels e/ou TikTok
export async function queueDance(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const link = typeof body.link === "string" ? body.link.trim() : "";
  const tg = tgVideo(body);
  const file = tg ? "telegram" : typeof body.path === "string" ? body.path : "";
  if (link && !/^https:\/\/\S+$/.test(link)) throw new Problem(400, "Link inválido.");
  if (file && !tg && !/^danca\/[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(file)) throw new Problem(400, "Vídeo inválido.");
  if (!link === !file) throw new Problem(400, "Mande o link ou o vídeo da dancinha.");
  // 06/11: "trocar" = Trocar pessoa (a cena e a roupa vem do video; ate 12 s);
  // sem modo = Copiar dancinha (pedidos de antes e o estudio antigo)
  // 07/12: video pronto (feito por ele, ja com a Luna): nao gera nada, so agenda (0 credito)
  const ready = body.ready === true;
  if (ready && !tg && !file) throw new Problem(400, "Mande o arquivo do vídeo pronto.");
  const swap = !ready && body.mode === "trocar";
  const seconds = Number(body.seconds ?? 5);
  if (!ready && ![5, 8, 10, ...(swap ? [12] : [])].includes(seconds)) throw new Problem(400, swap ? "O Trocar pessoa tem 5, 8, 10 ou 12 segundos." : "A dancinha tem 5, 8 ou 10 segundos.");
  const outfit = !swap && !ready && typeof body.outfit === "string" ? body.outfit.trim().slice(0, 60) : "";
  const outfitRef = swap || ready ? "" : outfitRefOf(body);
  // quem vira a Luna: ponto (fracao do quadro) da pessoa escolhida
  const pt = (body.point ?? null) as { x?: unknown; y?: unknown } | null;
  const point = swap && pt && [pt.x, pt.y].every((n) => typeof n === "number" && n > 0 && n < 1) ? { point: { x: Number(pt.x), y: Number(pt.y) } } : {};
  const raw: unknown[] = Array.isArray(body.slots) ? body.slots : ["reels", "tiktok"];
  const keys = [...new Set(raw.map(String))].filter((k) => k === "reels" || k === "tiktok");
  if (!keys.length) throw new Problem(400, "Marque Reels, TikTok ou os dois.");
  // "auto": vai para o proximo horario vazio do formato (metas do dia)
  const auto = body.scheduled_at === "auto";
  const when = auto ? Date.now() + 2 * 3600_000 : typeof body.scheduled_at === "string" ? Date.parse(body.scheduled_at) : NaN;
  if (Number.isNaN(when)) throw new Problem(400, "Escolha o horário da publicação.");
  const taken: string[] = [];
  const first = auto && keys[0] === "reels" ? await nextSlot("Reels", taken) : new Date(when).toISOString();
  // sem legenda: a automatica do dia da publicacao (02/11: Reels saiam so com as hashtags)
  const caption = (typeof body.caption === "string" ? body.caption.trim().slice(0, 2200) : "") || danceCaption(first, link || file, personaId());
  const hashtags = cleanTags(body.hashtags);
  // som: o original da dancinha (padrao; na aprovacao do Telegram da para trocar pela musica do Instagram) ou sem som
  const sound = body.sound === "sem" ? "sem" : "original";
  // nota do video ja dada no pedido pelo Telegram (03/11): o robo nao avalia de novo
  const score = Number(body.rating);
  const rating = body.rating !== undefined && Number.isInteger(score) && score >= 0 && score <= 100 ? { rating: { score, at: new Date().toISOString() } } : {};
  const motion = { ...(link ? { link } : (tg ?? { path: file })), seconds, ...(outfit ? { outfit } : {}), ...(outfitRef ? { outfit_ref: outfitRef } : {}), sound, ...rating, ...(swap ? { mode: "trocar" as const, ...point } : {}), ...(ready ? { ready: true } : {}) };
  const plan = await dbInsert<PlanRow>("content_plans", {
    title: `${ready ? "Vídeo pronto" : "Dancinha"} do chat (${keys.map((k) => (k === "reels" ? "Reels" : "TikTok")).join(" + ")}${outfit ? `, roupa ${outfit}` : outfitRef ? ", roupa da foto" : ""})`,
    request: { source: "chat-dance", slots: keys, motion },
    status: "aprovado",
    approved_at: new Date().toISOString(),
  });
  const items: ItemRow[] = [];
  for (const [position, key] of keys.entries()) {
    items.push(
      await dbInsert<ItemRow>("content_plan_items", {
        plan_id: plan.id,
        position,
        scheduled_at: items[0] ? items[0].scheduled_at : first,
        network: key === "reels" ? "instagram" : "tiktok",
        format: key === "reels" ? "Reels" : "Vídeo",
        kind: "video",
        adult: false,
        prompt: ready ? "Vídeo pronto (sem gerar)" : `Dancinha (Copiar movimento${outfit ? `, roupa ${outfit}` : ""})`,
        caption,
        hashtags,
        status: "na_fila",
        ...(items[0] ? { source_item_id: items[0].id } : {}),
      })
    );
  }
  await audit("dancinha", "content_plan_items", items[0].id, { destino: keys.join(","), fonte: link ? "link" : "video", segundos: seconds });
  // Copiar movimento: 1 credito por segundo + 1 do clone
  return { status: 200, body: { item: items[0], items, estimate: { images: 0, videos: 1, credits: ready ? 0 : seconds + 1 } } };
}

// Foto avulsa (chat do estudio e pedido pelo Telegram): um ou mais destinos;
// uma foto por proporcao (Feed quadrado; Stories, TikTok e +18 em 9:16) e os
// destinos da mesma proporcao reaproveitam. 409 "repetida": o mesmo pedido ha
// pouco (so entra de novo com force).
export async function queueQuick(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  // um ou mais destinos; uma foto por proporcao (Feed quadrado; Stories,
  // TikTok e +18 em 9:16) e os destinos da mesma proporcao reaproveitam
  const raw: unknown[] = Array.isArray(body.slots) ? body.slots : [body.slot];
  // ordem fixa (Feed, Stories, ..., TikTok): quem gera e quem reaproveita nao depende da ordem dos cliques
  const order = Object.keys(SLOTS);
  const keys = ([...new Set(raw.map((k) => String(k ?? "")))] as SlotKey[]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (!keys.length || keys.length > 4 || keys.some((k) => !SLOTS[k] || SLOTS[k].kind !== "image")) throw new Problem(400, "Escolha o destino da foto.");
  if (keys.includes("telegram18") && keys.length > 1) throw new Problem(400, "Foto +18 vai só para o canal do Telegram: não dá para juntar com Instagram ou TikTok.");
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 2000) : "";
  if (!prompt) throw new Problem(400, "Escreva o pedido da foto.");
  // "auto": vai para o proximo horario vazio do formato (metas do dia)
  const auto = body.scheduled_at === "auto";
  const when = auto ? Date.now() + 2 * 3600_000 : typeof body.scheduled_at === "string" ? Date.parse(body.scheduled_at) : NaN;
  if (Number.isNaN(when)) throw new Problem(400, "Escolha o horário da publicação.");
  const taken: string[] = [];
  const refPath = typeof body.ref_path === "string" ? body.ref_path : "";
  if (refPath && !/^refs\/[0-9a-f-]{36}\.jpg$/.test(refPath)) throw new Problem(400, "Foto de referência inválida.");
  // album (01/11): 2 ou 3 fotos parecidas, uma por Criar (a 1a e ref_path)
  const refPaths = Array.isArray(body.ref_paths) ? body.ref_paths.filter((r): r is string => typeof r === "string") : [];
  if (refPaths.length > 3 || refPaths.some((r) => !/^refs\/[0-9a-f-]{36}\.jpg$/.test(r))) throw new Problem(400, "Fotos de referência inválidas.");
  // carrossel: varias fotos do mesmo ensaio no Feed, no TikTok e no +18 (01/11:
  // 6 ou 9 fotos de uma vez no canal, com uma historinha so)
  const photos = body.photos === undefined ? 1 : Number(body.photos);
  if (!Number.isInteger(photos) || photos < 1 || photos > 10) throw new Problem(400, "O carrossel vai de 2 a 10 fotos.");
  if (photos > 1 && !keys.some((k) => k === "feed" || k === "tiktok" || k === "telegram18")) throw new Problem(400, "Carrossel só no Instagram Feed, no TikTok ou no +18.");
  // trava (30/10): o mesmo pedido para o mesmo destino nas ultimas 12 h nao
  // entra de novo sem confirmar (o botao reaparecia e a foto saia 2-3 vezes)
  if (body.force !== true) {
    const recent = await dbSelect<{ created_at: string; status: string; format: string }>(
      "content_plan_items",
      `select=created_at,status,format&prompt=eq.${encodeURIComponent(prompt)}&format=eq.${encodeURIComponent(SLOTS[keys[0]].format)}&status=not.in.(cancelado,falhou)&created_at=gt.${new Date(Date.now() - 12 * 3600_000).toISOString()}&order=created_at.desc&limit=1`
    );
    if (recent[0]) {
      const at = new Date(recent[0].created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
      return { status: 409, body: { code: "repetida", detail: `Essa foto já foi pedida hoje às ${at} (${recent[0].status.replace("_", " ")}). Gerar de novo gasta mais crédito.` } };
    }
  }
  // +18: canal VIP e/ou pacotes do bot de vendas (Ensaio, Album VIP)
  const adultDest = keys.includes("telegram18") ? normalizeFlags({ adultDest: body.adultDest }, 1).adultDest : undefined;
  if (adultDest) {
    const problem = flagProblem("telegram", ["Canal"], { adultDest });
    if (problem) throw new Problem(400, problem);
  }
  const stamp = new Date().toISOString();
  const plan = await dbInsert<PlanRow>("content_plans", {
    title: `Foto avulsa do chat (${keys.map((k) => SLOTS[k].label).join(" + ")}${photos > 1 ? `, carrossel de ${photos}` : ""})`,
    request: { source: "chat", slot: keys[0], slots: keys, ...(photos > 1 ? { photos } : {}), ...(refPath ? { reference: refPath } : {}), ...(refPath && refPaths.length > 1 ? { references: refPaths } : {}), ...(adultDest ? { adultDest } : {}) },
    status: "aprovado",
    approved_at: stamp,
  });
  const caption = typeof body.caption === "string" ? body.caption.slice(0, 4000) : "";
  const hashtags = cleanTags(body.hashtags);
  const items: ItemRow[] = [];
  for (const [position, key] of keys.entries()) {
    const slot = SLOTS[key];
    items.push(
      await dbInsert<ItemRow>("content_plan_items", {
        plan_id: plan.id,
        position,
        scheduled_at:
          auto && (key === "feed" || key === "stories")
            ? await nextSlot(key === "feed" ? "Feed" : "Stories", taken)
            : auto && key === "telegram18" && (!adultDest || adultDest.channel)
              ? await nextSlot("Canal", taken)
              : auto && items[0]
              ? items[items.length - 1].scheduled_at
              : new Date(when).toISOString(),
        network: slot.network,
        format: slot.format,
        kind: "image",
        adult: slot.adult,
        prompt,
        caption,
        hashtags,
        status: "na_fila",
        ...(() => {
          // mesma proporcao reaproveita; o TikTok sem foto vertical usa a do Feed
          const lead =
            items.find((it) => !it.source_item_id && aspectOf(it.format) === aspectOf(slot.format)) ??
            (key === "tiktok" && !keys.some((k) => k === "stories" || k === "telegram18") ? items.find((it) => !it.source_item_id) : undefined);
          return lead ? { source_item_id: lead.id } : {};
        })(),
      })
    );
  }
  await audit("foto_avulsa", "content_plan_items", items[0].id, { destino: keys.join(",") });
  const estimate = credits(items);
  // carrossel: cada Criar da Naiaflow entrega 3 fotos da mesma cena (1 credito);
  // passando de 3, outro Criar com a mesma referencia (1 credito a cada 3 fotos)
  const carouselCredits = creditsFor(photos);
  return { status: 200, body: { item: items[0], items, estimate: { ...estimate, images: estimate.images * photos, credits: estimate.credits * carouselCredits } } };
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  const reply = (status: number, body: object) => {
    res.statusCode = status;
    res.end(JSON.stringify(body));
  };
  if (!(await isAuthenticated(req))) return reply(401, { detail: "Sessão expirada. Entre de novo." });
  if (!supabaseConfigured()) return reply(501, { detail: "Banco (Supabase) ainda não configurado na Vercel." });

  try {
    if (req.method === "GET") {
      const plans = await dbSelect<PlanRow>("content_plans", "select=*&order=created_at.desc&limit=20");
      const out = [];
      for (const p of plans) {
        const items = await itemsOf(p.id);
        out.push({ ...p, items, estimate: credits(items), pending: items.filter((i) => !i.prompt && !i.source_item_id && i.status !== "cancelado").length });
      }
      return reply(200, { plans: out });
    }
    if (req.method !== "POST") return reply(405, { detail: "Use GET ou POST." });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}") as Record<string, unknown>;

    if (body.action === "generate") {
      const start = String(body.start ?? "");
      const end = String(body.end ?? "");
      const perDay = (body.perDay ?? {}) as Partial<Record<SlotKey, number>>;
      const tiktokReuse = body.tiktokReuse !== false;
      // Feed em carrossel de 3 (um Criar da Naiaflow entrega 3 fotos: 1 credito)
      const feedPhotos = body.feedCarousel === false ? 1 : 3;
      const slots = buildSlots(start, end, perDay, tiktokReuse);
      const theme = typeof body.theme === "string" ? body.theme.slice(0, 1000) : "";
      const title = `${start.split("-").reverse().join("/")} a ${end.split("-").reverse().join("/")}`;
      const plan = await dbInsert<PlanRow>("content_plans", { title, request: { start, end, perDay, theme, tiktokReuse, feedPhotos } });
      const rows = slots.map((s, position) => ({
        plan_id: plan.id,
        position,
        scheduled_at: s.scheduled_at,
        network: SLOTS[s.key].network,
        format: SLOTS[s.key].format,
        kind: SLOTS[s.key].kind,
        adult: SLOTS[s.key].adult,
      }));
      const inserted = await dbInsertIgnoringDuplicates<ItemRow>("content_plan_items", rows, "plan_id,position");
      // TikTok aponta para o Feed do mesmo dia (depois de inserir, ja com ids)
      const byPos = new Map(inserted.map((r) => [r.position, r]));
      for (const [pos, s] of slots.entries()) {
        if (s.reuseOf !== null) await dbUpdateWhere("content_plan_items", `id=eq.${byPos.get(pos)!.id}`, { source_item_id: byPos.get(s.reuseOf)!.id });
      }
      await audit("planejar", "content_plans", plan.id, { itens: slots.length });
      const items = await itemsOf(plan.id);
      return reply(200, { plan: { ...plan, items, estimate: credits(items), pending: items.filter((i) => !i.source_item_id).length } });
    }

    // Foto avulsa pedida na Conversa do Assistente: um plano de 1 item, ja
    // aprovado, direto na fila do robo do PC (gera, cria a publicacao e manda
    // para a analise no Telegram, igual aos itens de um plano).
    // Dancinha pelo chat: o video de referencia sobe para o armazenamento
    // temporario (o robo baixa de la) ou vai so o link (TikTok, Instagram...)
    if (body.action === "dance-url") {
      const mime = String(body.mime_type ?? "");
      const ext = mime === "video/mp4" ? "mp4" : mime === "video/quicktime" ? "mov" : mime === "video/webm" ? "webm" : "";
      if (!ext) throw new Problem(400, "Mande o vídeo em MP4, MOV ou WEBM.");
      const size = Number(body.size_bytes);
      if (!Number.isFinite(size) || size <= 0 || size > 50 * 1024 * 1024) throw new Problem(400, "O vídeo pode ter no máximo 50 MB.");
      const path = `danca/${randomUUID()}.${ext}`;
      return reply(200, { path, url: await storageUploadUrl(UPLOAD_BUCKET, path) });
    }

    // metas do dia: o que ja esta garantido nos proximos dias (painel)
    if (body.action === "coverage") {
      const days = Math.min(30, Math.max(1, Number(body.days ?? 14) || 14));
      return reply(200, { days: await coverage(days) });
    }

    // roupas de "Minhas roupas" da Naiaflow (05/11: o robo atualiza a lista)
    if (body.action === "outfits") {
      return reply(200, { names: await outfitList() });
    }

    // foto de referencia (IMG1) da foto avulsa: o robo baixa e anexa no Criar
    if (body.action === "ref-url") {
      const path = `refs/${randomUUID()}.jpg`;
      return reply(200, { path, url: await storageUploadUrl(UPLOAD_BUCKET, path) });
    }

    if (body.action === "long-video") {
      const out = await queueLongVideo(body);
      return reply(out.status, out.body);
    }

    if (body.action === "dance") {
      const out = await queueDance(body);
      return reply(out.status, out.body);
    }

    if (body.action === "quick") {
      const out = await queueQuick(body);
      return reply(out.status, out.body);
    }

    // acoes de item chegam com o id do item; as de plano, com plan_id
    const planId =
      typeof body.plan_id === "string"
        ? body.plan_id
        : (await dbSelect<{ plan_id: string }>("content_plan_items", `select=plan_id&id=eq.${uuid(body.id)}`))[0]?.plan_id;
    if (!planId) throw new Problem(404, "Item não encontrado.");
    const plan = await getPlan(planId);

    if (body.action === "fill") {
      if (plan.status !== "rascunho") throw new Problem(409, "Este plano já foi aprovado ou cancelado.");
      const items = await itemsOf(plan.id);
      const empty = items.filter((i) => !i.prompt && !i.source_item_id && i.status !== "cancelado");
      // um modo por chamada: primeiro as redes, depois o +18 (cada um com a sua IA)
      const mode: Mode = empty.some((i) => !i.adult) ? "normal" : "adulto";
      const batch = empty.filter((i) => i.adult === (mode === "adulto")).slice(0, FILL_BATCH);
      const written = batch.length ? await writeBatch(mode, plan, batch) : 0;
      const fresh = await itemsOf(plan.id);
      await syncReused(fresh);
      const after = await itemsOf(plan.id);
      return reply(200, { written, pending: after.filter((i) => !i.prompt && !i.source_item_id && i.status !== "cancelado").length, plan: { ...plan, items: after, estimate: credits(after) } });
    }

    if (body.action === "update-item" || body.action === "remove-item") {
      if (plan.status !== "rascunho") throw new Problem(409, "Só dá para mexer nos itens antes de aprovar o plano.");
      const id = uuid(body.id);
      if (body.action === "remove-item") {
        await dbUpdateWhere("content_plan_items", `source_item_id=eq.${id}`, { source_item_id: null });
        await dbDelete("content_plan_items", `id=eq.${id}`);
      } else {
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof body.prompt === "string") patch.prompt = body.prompt.slice(0, 2000);
        if (typeof body.caption === "string") patch.caption = body.caption.slice(0, 4000);
        if (body.hashtags !== undefined) patch.hashtags = cleanTags(body.hashtags);
        if (typeof body.scheduled_at === "string" && !Number.isNaN(Date.parse(body.scheduled_at))) patch.scheduled_at = new Date(body.scheduled_at).toISOString();
        await dbUpdateWhere("content_plan_items", `id=eq.${id}`, patch);
      }
      const items = await itemsOf(plan.id);
      await syncReused(items);
      const after = await itemsOf(plan.id);
      return reply(200, { plan: { ...plan, items: after, estimate: credits(after) } });
    }

    if (body.action === "approve") {
      if (plan.status !== "rascunho") throw new Problem(409, "Este plano já foi aprovado ou cancelado.");
      const items = await itemsOf(plan.id);
      if (items.some((i) => !i.prompt && i.status !== "cancelado")) throw new Problem(400, "Ainda há itens sem prompt: espere a IA terminar de escrever.");
      const saved = await dbUpdate<PlanRow>("content_plans", `id=eq.${plan.id}&status=eq.rascunho`, { status: "aprovado", approved_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      if (!saved) throw new Problem(409, "O plano mudou em outro lugar. Recarregue.");
      await dbUpdateWhere("content_plan_items", `plan_id=eq.${plan.id}&status=eq.planejado`, { status: "na_fila", updated_at: new Date().toISOString() });
      await audit("aprovar_plano", "content_plans", plan.id, credits(items));
      const after = await itemsOf(plan.id);
      return reply(200, { plan: { ...saved, items: after, estimate: credits(after) } });
    }

    if (body.action === "cancel") {
      await dbUpdateWhere("content_plans", `id=eq.${plan.id}`, { status: "cancelado", updated_at: new Date().toISOString() });
      for (const st of ["planejado", "na_fila"]) await dbUpdateWhere("content_plan_items", `plan_id=eq.${plan.id}&status=eq.${st}`, { status: "cancelado", updated_at: new Date().toISOString() });
      await audit("cancelar_plano", "content_plans", plan.id, {});
      const after = await itemsOf(plan.id);
      return reply(200, { plan: { ...plan, status: "cancelado", items: after, estimate: credits(after) } });
    }

    return reply(400, { detail: "Ação desconhecida." });
  } catch (e) {
    if (e instanceof Problem || e instanceof AiError) return reply(e.status, { detail: e.message });
    return reply(500, { detail: e instanceof Error ? e.message : String(e) });
  }
}
