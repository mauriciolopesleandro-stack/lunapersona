import type { IncomingMessage, ServerResponse } from "http";
import { createHmac, timingSafeEqual } from "crypto";
import { isAuthenticated } from "./_auth.js";
import { Problem, cancelDraftPost, cancelUnpublishedPost, createDraftPost, reviewOnTelegram, submitPost, uploadUrlsFor } from "./_posts_api.js";
import { storeConfigured, storeGet, storeIncr, storeSet } from "./_store.js";
import { audit, dbInsertIgnoringDuplicates, dbSelect, dbUpdate, dbUpdateWhere, personasReady, storageReadUrl, storageRemove, storageUploadUrl, supabaseConfigured } from "./_supabase.js";
import { DEFAULT_PERSONA, PERSONAS } from "./_persona.js";
import { UPLOAD_BUCKET } from "./_posts.js";
import { sendNotice, telegram, telegramConfig } from "./_telegram.js";
import { normalizeFlags, type AdultDest, type IgAudioFlag } from "./_flags.js";
import { igAudioSearch, igConnection } from "./_instagram.js";
import { forgetLessons, learnFromCorrection, learnFromPhoto, listLessons } from "./_lessons.js";

// /api/studio?r=worker - a automacao local (parte B do fluxo): um programa no
// PC do administrador (Python + Playwright, pasta worker/) pega os itens dos
// planos aprovados, gera a midia na Naiaflow, salva na pasta do estudio e
// devolve aqui; o estudio cria a publicacao de cada destino e manda para a
// analise no bot do Telegram. O PC nunca guarda a chave do banco: fala so com
// esta rota, com a chave do PC (Bearer), derivada da TOKEN_ENCRYPTION_KEY e de
// uma "geracao" que o administrador troca para revogar.
//
// Com login (estudio):
//   GET                          -> { paired, lastSeen, queue }
//   POST { action: "pair" }      -> nova chave do PC + arquivo de configuracao (a anterior para de valer)
// Com a chave do PC:
//   POST { action: "ping", start? } -> { queue }; start: o robo acabou de abrir, o que
//                                   ficou em "gerando" (robo fechado no meio) volta para a fila
//   POST { action: "next" }      -> proximo item da fila (vira "gerando") ou { item: null };
//                                   correcao pedida no Telegram vem com edit { source, instruction }:
//                                   o PC edita a foto que ja tem (opcao Editar da Naiaflow)
//                                   Reels (kind "video"): o PC gera a foto e monta no proprio PC o
//                                   video com zoom leve (gratis, sem credito de video)
//                                   carrossel (Feed/TikTok): vem prompts [] com uma variacao por foto
//   POST { action: "done", id, local_path, size_bytes, video_path?, video_size?, more_paths? }
//                                -> cadastra a midia, cria as publicacoes (o item e os que
//                                   reaproveitam a foto) e devolve os destinos; Reels sai com
//                                   uma musica em alta da biblioteca do Instagram
//   POST { action: "upload-url", post_id, version, size_bytes, mime_type? } -> link para subir a copia daquele destino
//   POST { action: "upload-url", post_id, version, items: [{ position, size_bytes, mime_type }] }
//                                -> { urls } (carrossel: todas as fotos da publicacao de uma vez)
//   POST { action: "uploaded", id } -> manda cada publicacao do item para a analise no bot
//   POST { action: "requeue", id (comeco), photos? } -> item que falhou volta para a fila
//   POST { action: "learn", prompt, image } -> a IA com visao compara a foto (data URL JPEG
//                                   pequena) com o pedido e guarda a licao para a Conversa (api/_lessons.ts)
//   POST { action: "fail", id, error } -> volta para a fila ou, sem tentativas, falhou (aviso no Telegram)
//   POST { action: "rate-ref", id, frames: [data URL JPEG] } -> nota de 0 a 100 do video de referencia
//                                   da dancinha (api/_ref_rating.ts); { go: false } = nao gerar

const GEN_KEY = "luna:worker-gen";
const SEEN_KEY = "luna:worker-seen";

async function generation(): Promise<string> {
  if (!storeConfigured()) return "1";
  return (await storeGet(GEN_KEY).catch(() => null)) ?? "1";
}

function workerToken(gen: string): string {
  const key = process.env.TOKEN_ENCRYPTION_KEY;
  if (!key || key.length < 32) throw new Problem(501, "Falta TOKEN_ENCRYPTION_KEY na Vercel.");
  return createHmac("sha256", key).update(`luna-worker-v1|${gen}`).digest("base64url");
}

async function authorizedWorker(req: IncomingMessage): Promise<boolean> {
  const given = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (!given) return false;
  const expected = workerToken(await generation());
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface ItemRow {
  id: string;
  plan_id: string;
  scheduled_at: string;
  network: "instagram" | "tiktok" | "telegram";
  format: string;
  kind: "image" | "video";
  adult: boolean;
  prompt: string;
  caption: string;
  hashtags: string[];
  source_item_id: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  post_id: string | null;
  media_path: string | null;
  note: string | null;
}

function folderFor(item: ItemRow): string {
  const month = new Date(item.scheduled_at).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
  return item.adult ? `conteudos/${month}/+18` : `conteudos/${month}`;
}

function fileNameFor(item: ItemRow): string {
  const when = new Date(item.scheduled_at).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 16).replace(/[-: ]/g, "");
  const dest = item.adult ? "telegram18" : `${item.network}-${item.format}`.toLowerCase();
  // a correcao nao sobrescreve a foto anterior
  const suffix = isRework(item) ? `-correcao-${Date.now().toString(36)}` : "";
  return `plano-${when}-${dest}-${item.id.slice(0, 8)}${suffix}.jpg`;
}

// Correcao pedida no Telegram: o item ja tem foto (media_path) e o pedido fica
// na nota ate o robo terminar.
const CORRECTION_PREFIX = "Correção: ";
function isCorrection(item: ItemRow): boolean {
  return Boolean(item.media_path) && (item.note ?? "").startsWith(CORRECTION_PREFIX);
}

// Acao da Naiaflow pedida pelo botao do Telegram (ex.: rachadinha), em fotos
// escolhidas da publicacao: a nota guarda o pedido em JSON ate o robo terminar.
const ACTION_PREFIX = "Ação: ";
export const NAIA_ACTIONS = { rachadinha: "Adicionar rachadinha" } as const;
export const ACTION_LEVELS = ["Leve", "Médio", "Pesado"] as const;
interface ActionSpec {
  action: keyof typeof NAIA_ACTIONS;
  level: (typeof ACTION_LEVELS)[number];
  photos: number[]; // 1 = primeira foto da publicacao
}
function actionOf(item: ItemRow): ActionSpec | null {
  if (!item.media_path || !(item.note ?? "").startsWith(ACTION_PREFIX)) return null;
  try {
    return JSON.parse((item.note ?? "").slice(ACTION_PREFIX.length)) as ActionSpec;
  } catch {
    return null;
  }
}
// correcao ou acao: mexe so na publicacao pedida, com as fotos que ela ja tem
const isRework = (item: ItemRow) => isCorrection(item) || actionOf(item) !== null;

// fotos da publicacao, na ordem (caminho no PC de cada uma)
async function postPhotoPaths(postId: string): Promise<string[]> {
  const links = await dbSelect<{ media_id: string; position: number }>("post_media", `select=media_id,position&post_id=eq.${postId}&order=position.asc`);
  if (!links.length) return [];
  const assets = await dbSelect<{ id: string; local_path: string }>("media_assets", `select=id,local_path&id=in.(${links.map((l) => l.media_id).join(",")})`);
  return links.map((l) => assets.find((a) => a.id === l.media_id)?.local_path ?? "").filter(Boolean);
}

// Telegram: botao de acao (rachadinha) numa publicacao do robo. Devolve
// quantas fotos ela tem (para escolher em quais aplicar) ou null se nao
// veio do robo.
export async function actionTarget(postId: string): Promise<{ photos: number } | null> {
  const [item] = await dbSelect<ItemRow>("content_plan_items", `select=*&post_id=eq.${postId}&media_path=not.is.null`);
  if (!item || item.kind !== "image") return null;
  const paths = await postPhotoPaths(postId);
  return paths.length ? { photos: paths.length } : null;
}

// A publicacao ja foi reprovada (decidePost); o item volta para a fila com o
// pedido da acao e o robo aplica nas fotos escolhidas.
export async function queueAction(postId: string, spec: ActionSpec): Promise<boolean> {
  const [hit] = await dbSelect<ItemRow>("content_plan_items", `select=*&post_id=eq.${postId}&media_path=not.is.null`);
  if (!hit) return false;
  // pedido no TikTok ou no Stories: a acao vai para o item dono das fotos, e o
  // resultado vale para todas as publicacoes dele (1 credito por foto, uma vez)
  const [owner] = hit.source_item_id ? await dbSelect<ItemRow>("content_plan_items", `select=*&id=eq.${hit.source_item_id}`) : [hit];
  const item = owner?.post_id && owner.media_path ? owner : hit;
  await dbUpdateWhere("content_plan_items", `id=eq.${item.id}`, {
    status: "na_fila",
    attempts: 0,
    note: (ACTION_PREFIX + JSON.stringify(spec)).slice(0, 1000),
    updated_at: new Date().toISOString(),
  });
  await audit("pedir_acao", "content_plan_items", item.id, { post_id: postId, ...spec });
  return true;
}

// 📣 do Telegram: fotos da publicacao (+18) que vao virar previa da chamada.
// O robo do PC pega a fila (blur-next), borra e manda de volta (preview-url/add).
const BLUR_KEY = "luna:borrar-fila";
export async function queueBlur(postId: string, positions: number[] | "all"): Promise<number> {
  if (!storeConfigured()) throw new Problem(501, "Falta o Upstash Redis na Vercel para a fila do borrão.");
  const media = await dbSelect<{ media_id: string; position: number }>("post_media", `select=media_id,position&post_id=eq.${postId}&order=position.asc`);
  const chosen = positions === "all" ? media : media.filter((m) => positions.includes(m.position + 1));
  if (!chosen.length) return 0;
  const assets = await dbSelect<{ id: string; local_path: string }>("media_assets", `select=id,local_path&id=in.(${chosen.map((m) => m.media_id).join(",")})`);
  const list = JSON.parse((await storeGet(BLUR_KEY).catch(() => null)) ?? "[]") as { local_path: string }[];
  const fresh = assets.filter((a) => !list.some((t) => t.local_path === a.local_path)).map((a) => ({ local_path: a.local_path, at: Date.now() }));
  await storeSet(BLUR_KEY, JSON.stringify([...list, ...fresh].slice(-50)));
  return fresh.length;
}

// fotos e Reels novos (sem reaproveitar outro item) e correcoes, que tem foto
// propria (no Reels, media_path e a foto de onde o video sai)
// 26/12: o par (TikTok) de um video que falhou no fim ja tinha media_path e era pego
// como pedido novo (geraria e pagaria de novo). Agora o par so entra com correcao/acao.
const like = (prefix: string) => `note.like.${encodeURIComponent(prefix.slice(0, prefix.indexOf(":")))}*`;
const QUEUE_FILTER = `status=eq.na_fila&or=(source_item_id.is.null,and(media_path.not.is.null,or(${like(CORRECTION_PREFIX)},${like(ACTION_PREFIX)})))`;

// Carrossel: o plano da foto do chat guarda quantas fotos (request.photos). O
// robo gera todas no mesmo item (mesmo ensaio, pose e angulo diferentes); Feed e
// TikTok levam todas; Stories junto do Feed so a primeira (Stories sozinho leva todas).
async function photosOf(item: Pick<ItemRow, "plan_id" | "format">): Promise<number> {
  const [plan] = await dbSelect<{ request: { photos?: unknown; feedPhotos?: unknown } | null }>("content_plans", `select=request&id=eq.${item.plan_id}`);
  // plano da semana: o Feed sai em carrossel (feedPhotos); a foto avulsa usa photos.
  // +18 (Canal): as 3 fotos do mesmo Criar (1 credito) vao para o Telegram e o
  // administrador escolhe quais aprovar (pedido de 30/10). Stories (31/10): tambem
  // as 3, ele aprova todas (vira 3 Stories seguidos) ou escolhe
  const n = Number((item.format === "Feed" ? plan?.request?.feedPhotos : undefined) ?? plan?.request?.photos ?? (item.format === "Canal" || item.format === "Stories" ? 3 : 1));
  return Number.isInteger(n) && n > 1 && n <= 10 ? n : 1;
}

// poses do carrossel, como no guia de estilo (STYLE_GUIDE em api/_assistant.ts):
// mesmo momento, mesma roupa e lugar, pose diferente em cada foto
// (maos simples: gesto complicado perto do rosto costuma sair com defeito)
const CAROUSEL_POSES = [
  "de lado ou de costas, olhando por cima do ombro para a câmera, sorrindo, mãos na cintura",
  // nunca "mais perto da camera"/"do peito para cima": saia foto so do rosto (30/10)
  "uma mão no cabelo, da cintura para cima, com o cenário aparecendo atrás",
  "piscando para a câmera, mãos apoiadas, outro ângulo",
  "corpo inteiro dentro do quadro, da cabeça aos pés, de outro ângulo da câmera",
];

function carouselPrompts(prompt: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    i === 0
      ? prompt
      : `${prompt}\n\nFoto ${i + 1} de ${n} do mesmo momento: mesma pessoa, mesma roupa e mesmo lugar; agora ${CAROUSEL_POSES[(i - 1) % CAROUSEL_POSES.length]}. Enquadramento igual ou mais aberto que o da foto 1, nunca close só do rosto.`
  );
}

// Dancinha (plano "chat-dance"): o robo faz o Copiar movimento da Naiaflow com o
// link ou com o video enviado (link de leitura de 2 h), sem som, com a luna e a
// roupa escolhida; o mesmo video vai para o Reels e o TikTok.
interface Motion {
  link?: string;
  path?: string;
  // video mandado no bot do Telegram: o robo baixa direto de la (link de 1 h)
  tg_file?: string;
  tg_ext?: string;
  seconds: number;
  outfit?: string;
  outfit_ref?: string; // 05/11: foto da roupa mandada no pedido (refs/<uuid>.jpg)
  sound?: "original" | "sem";
  // video longo +18: quantos trechos de `seconds` o administrador aprovou (custo)
  segments?: number;
  start?: number; // video longo: so um pedaco (02/11), do segundo start, length s
  length?: number;
  long?: boolean;
  // nota do video de referencia (03/11): force = ele mandou gerar mesmo com nota baixa
  force?: boolean;
  rating?: { score: number; at: string };
  // 06/11: Trocar pessoa (sem = Copiar dancinha) e o ponto de quem vira a Luna
  mode?: "trocar";
  point?: { x: number; y: number };
  // 07/12: video pronto (feito por ele): o robo so baixa, ajusta para 1080x1920 e agenda, sem Naiaflow
  ready?: boolean;
}
// link de download do video mandado no bot de aprovacao (vale 1 h; o robo baixa na hora)
async function telegramFileUrl(fileId: string): Promise<string> {
  const config = await telegramConfig();
  if (!config.token) throw new Problem(503, "O bot do Telegram não está configurado.");
  const file = await telegram<{ file_path?: string }>(config.token, "getFile", { file_id: fileId });
  if (!file.file_path) throw new Problem(502, "O Telegram não entregou o vídeo.");
  return `https://api.telegram.org/file/bot${config.token}/${file.file_path}`;
}

// foto de referencia (IMG1) mandada na conversa: caminho no armazenamento temporario
// (album do Telegram: 2 ou 3 fotos, uma por Criar, na ordem)
async function referencesOf(item: Pick<ItemRow, "plan_id">): Promise<string[]> {
  const [plan] = await dbSelect<{ request: { reference?: string; references?: unknown } | null }>("content_plans", `select=request&id=eq.${item.plan_id}`);
  const ok = (r: unknown): r is string => typeof r === "string" && /^refs\/[0-9a-f-]{36}\.jpg$/.test(r);
  const many = Array.isArray(plan?.request?.references) ? plan.request.references.filter(ok).slice(0, 3) : [];
  if (many.length) return many;
  const ref = plan?.request?.reference;
  return ok(ref) ? [ref] : [];
}

// +18: destinos escolhidos na hora (canal VIP e/ou pacotes); sem nada = so o canal
async function adultDestOf(item: Pick<ItemRow, "plan_id">): Promise<AdultDest | undefined> {
  const [plan] = await dbSelect<{ request: { adultDest?: unknown } | null }>("content_plans", `select=request&id=eq.${item.plan_id}`);
  return normalizeFlags({ adultDest: plan?.request?.adultDest }, 1).adultDest;
}

async function motionOf(item: Pick<ItemRow, "plan_id">): Promise<Motion | null> {
  const [plan] = await dbSelect<{ request: { source?: string; motion?: Motion } | null }>("content_plans", `select=request&id=eq.${item.plan_id}`);
  const source = plan?.request?.source;
  return (source === "chat-dance" || source === "chat18-long") && plan?.request?.motion ? plan.request.motion : null;
}

async function queueSize(): Promise<number> {
  const rows = await dbSelect<{ id: string }>("content_plan_items", `select=id&${QUEUE_FILTER}`);
  return rows.length;
}

// Telegram: "Pedir correcao" de uma publicacao que veio do plano. A publicacao
// ja foi reprovada (decidePost); o item volta para a fila do robo, que edita a
// foto com o pedido. Sem item do plano (publicacao feita a mao) devolve false.
export async function queueCorrection(postId: string, text: string): Promise<boolean> {
  const [item] = await dbSelect<ItemRow>("content_plan_items", `select=*&post_id=eq.${postId}&media_path=not.is.null`);
  if (!item) return false;
  await learnFromCorrection(item.prompt, text);
  // carrossel: a correcao de uma foto so nao cabe aqui; a publicacao volta para rascunho
  if ((await photosOf(item)) > 1) return false;
  await dbUpdateWhere("content_plan_items", `id=eq.${item.id}`, {
    status: "na_fila",
    attempts: 0,
    note: (CORRECTION_PREFIX + text.trim()).slice(0, 1000),
    updated_at: new Date().toISOString(),
  });
  await audit("pedir_correcao", "content_plan_items", item.id, { post_id: postId });
  return true;
}

async function getItem(id: unknown): Promise<ItemRow> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Problem(400, "Item inválido.");
  const [item] = await dbSelect<ItemRow>("content_plan_items", `select=*&id=eq.${id}`);
  if (!item) throw new Problem(404, "Item não encontrado.");
  return item;
}

// o item e os que reaproveitam a mesma foto (TikTok com a foto do Feed); a
// correcao vale so para a publicacao corrigida
async function familyOf(item: ItemRow): Promise<ItemRow[]> {
  if (isCorrection(item)) return [item];
  const reusers = await dbSelect<ItemRow>("content_plan_items", `select=*&source_item_id=eq.${item.id}`);
  return [item, ...reusers.filter((r) => r.status !== "cancelado")];
}

async function notify(text: string) {
  await sendNotice(await telegramConfig(), text).catch(() => undefined);
}

// Reels do plano: uma das musicas em alta da biblioteca do Instagram (so pela
// conexao do Facebook). Sem conexao ou sem resposta, o Reels sai sem musica;
// o administrador ve a escolhida na mensagem de aprovacao do Telegram.
async function reelsAudio(): Promise<IgAudioFlag | undefined> {
  try {
    const conn = await igConnection();
    if (!conn || conn.provider !== "facebook_login") return undefined;
    const top = (await igAudioSearch(conn, "")).slice(0, 5);
    const pick = top[Math.floor(Math.random() * top.length)];
    return pick ? { id: pick.id, title: pick.title, artist: pick.artist } : undefined;
  } catch {
    return undefined;
  }
}

function safeLocalPath(raw: unknown, ext: string): string {
  const path = String(raw ?? "");
  if (!path.startsWith("conteudos/") || path.includes("..") || !path.toLowerCase().endsWith(ext)) throw new Problem(400, "Caminho do arquivo inválido.");
  return path;
}

function safeSize(raw: unknown): number {
  const size = Number(raw);
  return Number.isSafeInteger(size) && size > 0 ? size : 0;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  const reply = (status: number, body: object) => {
    res.statusCode = status;
    res.end(JSON.stringify(body));
  };
  if (!supabaseConfigured()) return reply(501, { detail: "Banco (Supabase) ainda não configurado na Vercel." });

  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = req.method === "POST" ? (JSON.parse(raw || "{}") as Record<string, unknown>) : {};

    // --- estudio (login) -----------------------------------------------------------------------
    if (req.method === "GET" || body.action === "pair") {
      if (!(await isAuthenticated(req))) return reply(401, { detail: "Sessão expirada. Entre de novo." });
      if (req.method === "GET") {
        const lastSeen = storeConfigured() ? await storeGet(SEEN_KEY).catch(() => null) : null;
        return reply(200, { paired: storeConfigured() ? Boolean(await storeGet(GEN_KEY).catch(() => null)) : true, lastSeen, queue: await queueSize() });
      }
      if (!storeConfigured()) throw new Problem(501, "Falta conectar o banco Upstash Redis ao projeto na Vercel (aba Storage).");
      const gen = String(await storeIncr(GEN_KEY));
      const token = workerToken(gen);
      const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "");
      const proto = String(req.headers["x-forwarded-proto"] ?? "https").split(",")[0];
      await audit("parear_pc", "worker", null, { geracao: gen });
      const config = [
        "# Luna Studio - automacao local (gerado em Configuracoes). Nao compartilhe este arquivo.",
        `STUDIO_URL=${proto}://${host}`,
        `WORKER_TOKEN=${token}`,
        "",
      ].join("\n");
      return reply(200, { config });
    }

    // --- automacao local (chave do PC) ---------------------------------------------------------------
    if (req.method !== "POST") return reply(405, { detail: "Use POST." });
    if (!(await authorizedWorker(req))) return reply(401, { detail: "Chave do PC inválida. Gere outra em Configurações → Automação do PC." });
    if (storeConfigured()) await storeSet(SEEN_KEY, new Date().toISOString()).catch(() => undefined);
    const now = () => new Date().toISOString();

    if (body.action === "ping") {
      // robo recem-aberto (so roda um por vez): nada esta sendo gerado de verdade.
      // Item que ficou "gerando" porque o robo foi fechado no meio volta para a
      // fila na hora, sem esperar os 30 min (31/10: rachadinha parada)
      let released = 0;
      if (body.start === true) {
        const stuck = await dbSelect<{ id: string }>("content_plan_items", "select=id&status=eq.gerando");
        if (stuck.length) await dbUpdateWhere("content_plan_items", "status=eq.gerando", { status: "na_fila", updated_at: now() });
        released = stuck.length;
      }
      // as personas que o robo atende (a Luna sempre; as outras so com a migracao 0010 no banco)
      const ready = await personasReady();
      const personas = Object.values(PERSONAS)
        .filter((p) => p.id === DEFAULT_PERSONA || ready)
        .map(({ id, name, clone, hair }) => ({ id, name, clone, hair }));
      return reply(200, { ok: true, queue: await queueSize(), released, personas });
    }

    // --- previas da chamada (CTA) borradas no PC ----------------------------------------------------
    // fotos que o administrador mandou para a chamada pelo Telegram (📣): o robo borra
    if (body.action === "blur-next") {
      if (!storeConfigured()) return reply(200, { tasks: [] });
      const tasks = JSON.parse((await storeGet(BLUR_KEY).catch(() => null)) ?? "[]");
      if (Array.isArray(tasks) && tasks.length) await storeSet(BLUR_KEY, "[]");
      return reply(200, { tasks: Array.isArray(tasks) ? tasks : [] });
    }
    // a previa borrada (vendas/previa/...) entra na biblioteca e ganha o link para subir a copia
    if (body.action === "preview-url") {
      const local = String(body.local_path ?? "");
      const mime = body.mime_type === "video/mp4" ? "video/mp4" : "image/jpeg";
      if (!/^vendas\/previa\/[^/]+\.(jpg|mp4)$/i.test(local) || local.includes("..")) throw new Problem(400, "Caminho da prévia inválido.");
      const size = safeSize(body.size_bytes);
      if (!size || size > (mime === "image/jpeg" ? 5 : 20) * 1024 * 1024) throw new Problem(400, mime === "image/jpeg" ? "Prévia: foto de até 5 MB." : "Prévia: vídeo de até 20 MB.");
      await dbInsertIgnoringDuplicates(
        "media_assets",
        [{ local_path: local, kind: mime === "video/mp4" ? "video" : "image", mime_type: mime, size_bytes: size, title: local.split("/").pop()!.slice(0, 120), status: "aprovado", content_rating: "sensivel", created_at: now() }],
        "local_path"
      );
      const [m] = await dbSelect<{ id: string }>("media_assets", `select=id&local_path=eq.${encodeURIComponent(local)}`);
      if (!m) throw new Problem(500, "Não consegui cadastrar a prévia na biblioteca.");
      const path = `vendas/previa/${crypto.randomUUID()}.${mime === "video/mp4" ? "mp4" : "jpg"}`;
      return reply(200, { media_id: m.id, path, url: await storageUploadUrl(UPLOAD_BUCKET, path) });
    }
    if (body.action === "preview-add") {
      const mediaId = String(body.media_id ?? "");
      const path = String(body.path ?? "");
      if (!/^[0-9a-f-]{36}$/.test(mediaId) || !/^vendas\/previa\/[0-9a-f-]{36}\.(jpg|mp4)$/.test(path)) throw new Problem(400, "Prévia inválida.");
      // passa pela aprovacao no Telegram, como tudo que entra nas pastas de vendas
      const { sendFolderReview } = await import("./_sales.js");
      const sent = await sendFolderReview({ target: "previa", media_id: mediaId, path, label: "Prévias da chamada (CTA) — borrada pelo robô" });
      return reply(200, { added: sent, review: true });
    }
    // robo trabalhando num pedido longo (video +18 em trechos): segura o item como
    // "gerando" (sem isso, depois de 30 min ele voltaria para a fila no meio)
    if (body.action === "progress") {
      const id = String(body.id ?? "");
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Problem(400, "Item inválido.");
      await dbUpdateWhere("content_plan_items", `id=eq.${id}&status=eq.gerando`, { updated_at: now() });
      return reply(200, { ok: true });
    }
    // aviso curto do robo para o administrador (ex.: "nao achei partes intimas")
    if (body.action === "notice") {
      await sendNotice(await telegramConfig(), String(body.text ?? "").slice(0, 500)).catch(() => undefined);
      return reply(200, { ok: true });
    }

    if (body.action === "next") {
      // o PC pode ter caido no meio: item preso em "gerando" ha mais de 30 min volta para a fila
      const stale = new Date(Date.now() - 30 * 60_000).toISOString();
      await dbUpdateWhere("content_plan_items", `status=eq.gerando&updated_at=lt.${stale}`, { status: "na_fila", updated_at: now() });
      // pedido que ja falhou (ou caiu no meio) vai para o fim da fila: os outros
      // nao ficam esperando ele tentar de novo (31/10)
      const [item] = await dbSelect<ItemRow>(
        "content_plan_items",
        `select=*&${QUEUE_FILTER}&order=attempts.asc,scheduled_at.asc&limit=1`
      );
      if (!item) return reply(200, { item: null });
      const claimed = await dbUpdate<ItemRow>("content_plan_items", `id=eq.${item.id}&status=eq.na_fila`, { status: "gerando", attempts: item.attempts + 1, updated_at: now() });
      if (!claimed) return reply(200, { item: null });
      const motion = await motionOf(item);
      if (motion) {
        return reply(200, {
          item: {
            id: item.id,
            prompt: item.prompt,
            adult: item.adult,
            kind: "video",
            attempt: claimed.attempts,
            folder: folderFor(item),
            file: fileNameFor(item),
            targets: (await familyOf(item)).map((i) => ({ network: i.network, format: i.format })),
            motion: {
              ...(motion.link ? { link: motion.link } : {}),
              ...(motion.path ? { file_url: await storageReadUrl(UPLOAD_BUCKET, motion.path, 7200), file_name: motion.path.split("/").pop() } : {}),
              ...(motion.tg_file ? { file_url: await telegramFileUrl(motion.tg_file), file_name: `video.${motion.tg_ext ?? "mp4"}` } : {}),
              seconds: motion.seconds,
              ...(motion.outfit ? { outfit: motion.outfit } : {}),
              ...(motion.outfit_ref ? { outfit_url: await storageReadUrl(UPLOAD_BUCKET, motion.outfit_ref, 7200) } : {}),
              sound: motion.sound ?? "sem",
              ...(motion.long ? { long: true, segments: motion.segments, ...(motion.length ? { start: motion.start ?? 0, length: motion.length } : {}) } : {}),
              ...(motion.force ? { force: true } : {}),
              ...(motion.rating ? { rated: motion.rating.score } : {}),
              ...(motion.mode ? { mode: motion.mode } : {}),
              ...(motion.point ? { point: motion.point } : {}),
              ...(motion.ready ? { ready: true } : {}),
            },
          },
        });
      }
      const spec = actionOf(item);
      const sources = spec && item.post_id ? await postPhotoPaths(item.post_id) : [];
      const photos = isCorrection(item) || spec ? 1 : await photosOf(item);
      return reply(200, {
        item: {
          id: item.id,
          prompt: item.prompt,
          adult: item.adult,
          kind: item.kind,
          attempt: claimed.attempts,
          folder: folderFor(item),
          file: fileNameFor(item),
          // destinos que vao usar esta foto (o PC prepara uma copia para cada um)
          targets: (await familyOf(item)).map((i) => ({ network: i.network, format: i.format })),
          ...(isCorrection(item) ? { edit: { source: item.media_path, instruction: (item.note ?? "").slice(CORRECTION_PREFIX.length) } } : {}),
          // acao em fotos escolhidas: o PC aplica a acao nelas e mantem as outras
          ...(spec ? { naia_action: { name: NAIA_ACTIONS[spec.action], level: spec.level, photos: spec.photos, sources } } : {}),
          // carrossel: um Criar a cada 3 fotos, com a mesma referencia e o mesmo
          // look e lugar, mudando so a pose (01/11: o "Gerar um carrossel" da
          // Naiaflow perde o rosto depois da 3a foto e custa 3 creditos a cada 3)
          ...(photos > 1 ? { prompts: carouselPrompts(item.prompt, photos), carousel_action: false } : {}),
          // proporcao na Naiaflow: Feed quadrado, o resto em 9:16
          aspect: item.format === "Feed" ? "quadrado" : "vertical",
          // foto de referencia: o robo anexa como IMG1 (a luna copia pose e angulo)
          // (correcao e acao, como a rachadinha, partem da foto pronta: sem referencia; e a
          // referencia ja apagada nao derruba o pedido - 31/10 o robo caia em loop)
          // album: reference_urls tem uma por Criar (robos antigos usam so a 1a)
          ...(await (async () => {
            const refs = isRework(item) ? [] : await referencesOf(item);
            const urls = (await Promise.all(refs.map((r) => storageReadUrl(UPLOAD_BUCKET, r, 7200).catch(() => null)))).filter((u): u is string => !!u);
            return urls.length ? { reference_url: urls[0], ...(urls.length > 1 ? { reference_urls: urls } : {}) } : {};
          })()),
        },
      });
    }

    // aprendizado: copia pequena da foto que saiu; a IA compara com o pedido
    // (o robo manda o texto usado: o prompt ou o pedido de correcao)
    if (body.action === "learn") {
      if (typeof body.prompt !== "string" || !body.prompt.trim()) throw new Problem(400, "Mande o pedido usado na foto.");
      try {
        const model = typeof body.model === "string" ? body.model : undefined;
        return reply(200, { lesson: await learnFromPhoto(body.prompt, body.image, { model, dry: body.dry === true }) });
      } catch (e) {
        throw new Problem(502, `Análise da foto: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // licoes guardadas (reset: apaga todas, ex.: depois de trocar o modelo)
    if (body.action === "lessons") {
      if (body.reset === true) await forgetLessons();
      return reply(200, { lessons: await listLessons() });
    }

    // item que falhou volta para a fila (ex.: a Naiaflow gerou mas o robo nao
    // reconheceu; as fotos ja salvas no PC sao aproveitadas sem gastar credito).
    // Aceita o comeco do id (8 letras, como no registro do robo); photos muda o
    // tamanho do carrossel.
    if (body.action === "requeue") {
      const prefix = String(body.id ?? "").toLowerCase();
      if (!/^[0-9a-f]{8}/.test(prefix)) throw new Problem(400, "Informe o id do item (pelo menos 8 letras).");
      const failed = (await dbSelect<ItemRow>("content_plan_items", "select=*&status=eq.falhou&order=updated_at.desc&limit=50")).filter((i) => i.id.startsWith(prefix));
      if (failed.length !== 1) throw new Problem(404, `Achei ${failed.length} item(ns) com falha começando por ${prefix}.`);
      const it = failed[0];
      const photos = Number(body.photos);
      if (Number.isInteger(photos) && photos >= 1 && photos <= 10) {
        const [plan] = await dbSelect<{ request: Record<string, unknown> }>("content_plans", `select=request&id=eq.${it.plan_id}`);
        await dbUpdateWhere("content_plans", `id=eq.${it.plan_id}`, { request: { ...(plan?.request ?? {}), photos } });
      }
      await dbUpdateWhere("content_plan_items", `id=eq.${it.id}`, { status: "na_fila", attempts: 0, note: null, updated_at: now() });
      await audit("refazer_item", "content_plan_items", it.id, { photos: Number.isInteger(photos) ? photos : null });
      return reply(200, { id: it.id, folder: folderFor(it), file: fileNameFor(it) });
    }

    // roupas de "Minhas roupas" da Naiaflow, lidas pelo robo (05/11)
    if (body.action === "outfits") {
      const { saveOutfitList } = await import("./_outfit_list.js");
      return reply(200, { names: await saveOutfitList(body.names) });
    }

    // nota do video do pedido pelo Telegram, antes do Gerar (03/11)
    if (body.action === "ref-pending") {
      const { pendingRating } = await import("./_tg_video.js");
      return reply(200, { order: await pendingRating() });
    }
    if (body.action === "ref-rated") {
      const { saveRating } = await import("./_tg_video.js");
      const orderId = String(body.order_id ?? "");
      if (!/^[0-9a-f]{8}$/.test(orderId)) throw new Problem(400, "Pedido inválido.");
      if (typeof body.error === "string") {
        await saveRating(orderId, { error: body.error });
        return reply(200, { saved: true });
      }
      const { rateFrames } = await import("./_ref_rating.js");
      try {
        const rating = await rateFrames(Array.isArray(body.frames) ? (body.frames as string[]) : []);
        await saveRating(orderId, rating);
        return reply(200, rating);
      } catch (e) {
        await saveRating(orderId, { error: "não consegui dar a nota agora" });
        throw new Problem(502, `Nota do vídeo: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const item = await getItem(body.id ?? body.item_id);

    // nota do video de referencia antes de gastar credito (dancinha): quadros em JPEG
    if (body.action === "rate-ref") {
      if (item.status !== "gerando") throw new Problem(409, `O item está "${item.status}", não "gerando".`);
      const { rateReference } = await import("./_ref_rating.js");
      try {
        return reply(200, await rateReference(item, body.frames));
      } catch (e) {
        throw new Problem(502, `Nota da referência: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (body.action === "done") {
      if (item.status !== "gerando") throw new Problem(409, `O item está "${item.status}", não "gerando".`);
      // a foto fica no item (a correcao edita ela); no Reels a midia publicada e o video
      const localPath = safeLocalPath(body.local_path, ".jpg");
      const video = item.kind === "video";
      const assetPath = video ? safeLocalPath(body.video_path, ".mp4") : localPath;
      const spec = actionOf(item);
      const photos = isCorrection(item) || video
        ? 1
        : spec
          ? 1 + Math.min(Array.isArray(body.more_paths) ? body.more_paths.length : 0, 9)
          : await photosOf(item);
      const more = photos > 1 ? (Array.isArray(body.more_paths) ? body.more_paths : []).map((p) => safeLocalPath(p, ".jpg")) : [];
      if (more.length !== photos - 1) throw new Problem(400, `O carrossel tem ${photos} fotos: mande as outras ${photos - 1}.`);
      const sizes = Array.isArray(body.more_sizes) ? body.more_sizes : [];
      const paths = [assetPath, ...more];
      await dbInsertIgnoringDuplicates(
        "media_assets",
        paths.map((p, i) => ({
          local_path: p,
          kind: video ? "video" : "image",
          mime_type: video ? "video/mp4" : "image/jpeg",
          size_bytes: safeSize(i === 0 ? (video ? body.video_size : body.size_bytes) : sizes[i - 1]),
          title: (item.prompt.slice(0, 110) || "Gerada pela automação") + (photos > 1 ? ` (${i + 1}/${photos})` : ""),
          status: "rascunho",
          content_rating: item.adult ? "adulto" : "livre",
          created_at: now(),
        })),
        "local_path"
      );
      const mediaIds: string[] = [];
      for (const p of paths) {
        const [m] = await dbSelect<{ id: string }>("media_assets", `select=id&local_path=eq.${encodeURIComponent(p)}`);
        if (!m) throw new Problem(500, "Não consegui cadastrar a mídia na biblioteca.");
        mediaIds.push(m.id);
      }
      const media = { id: mediaIds[0] };
      const family = await familyOf(item);
      const correction = isRework(item);
      // a publicacao reprovada sai do caminho; a foto corrigida vira outra
      if (actionOf(item)) {
        for (const it of family) if (it.post_id) await cancelUnpublishedPost(it.post_id);
      } else if (correction && item.post_id) await cancelDraftPost(item.post_id);
      else if (!correction) {
        // nova tentativa de um pedido que ja tinha criado as publicacoes: as antigas
        // saem, senao ficavam duas iguais na agenda (26/12)
        for (const it of family) if (it.post_id) await cancelUnpublishedPost(it.post_id);
      }
      const groupId = family.length > 1 ? crypto.randomUUID() : null;
      const targets = [];
      for (const it of family) {
        const igAudio = it.network === "instagram" && it.format === "Reels" ? await reelsAudio() : undefined;
        const adultDest = it.network === "telegram" ? await adultDestOf(it) : undefined;
        // carrossel: Feed e TikTok com todas as fotos; Stories junto do Feed so com a
        // primeira, e Stories dono das fotos com todas (cada uma vira um Stories)
        const ids = it.format === "Stories" && it.id !== item.id ? [media.id] : mediaIds;
        const post = await createDraftPost({
          network: it.network,
          formats: [it.format],
          media_ids: ids,
          caption: it.caption,
          hashtags: it.hashtags,
          scheduled_at: it.scheduled_at,
          // +18 vai para o canal do Telegram (postagem manual, com lembrete); o resto e automatico
          publish_mode: it.network === "telegram" ? "manual" : "api",
          flags: { aiGenerated: true, ...(igAudio ? { igAudio } : {}), ...(adultDest ? { adultDest } : {}) },
          ...(groupId ? { group_id: groupId } : {}),
        });
        const submitted = await submitPost(post.id);
        await dbUpdateWhere("content_plan_items", `id=eq.${it.id}`, { post_id: post.id, media_path: localPath, ...(correction ? { note: null } : {}), updated_at: now() });
        targets.push({ item_id: it.id, post_id: post.id, version: submitted.version, network: it.network, format: it.format, photos: ids.length });
      }
      await audit(correction ? "corrigir_item" : "gerar_item", "content_plan_items", item.id, { publicacoes: targets.length });
      // dancinha pronta: o video de referencia enviado sai do armazenamento
      const motion = video ? await motionOf(item) : null;
      if (motion?.path) await storageRemove(UPLOAD_BUCKET, [motion.path]).catch(() => undefined);
      if (motion?.outfit_ref) await storageRemove(UPLOAD_BUCKET, [motion.outfit_ref]).catch(() => undefined);
      // a foto de referencia ja foi usada
      const refs = video ? [] : await referencesOf(item);
      if (refs.length) await storageRemove(UPLOAD_BUCKET, refs).catch(() => undefined);
      return reply(200, { media_id: media.id, targets });
    }

    if (body.action === "upload-url" && Array.isArray(body.items)) {
      const urls = await uploadUrlsFor(String(body.post_id ?? ""), body.version, body.items);
      return reply(200, { urls });
    }

    if (body.action === "upload-url") {
      const size = Number(body.size_bytes);
      const mime = body.mime_type === "video/mp4" ? "video/mp4" : "image/jpeg";
      const [url] = await uploadUrlsFor(String(body.post_id ?? ""), body.version, [{ position: 0, mime_type: mime, size_bytes: size }]);
      return reply(200, { url: url.url });
    }

    if (body.action === "uploaded") {
      const family = (await familyOf(item)).filter((i) => i.post_id);
      for (const it of family) {
        const [post] = await dbSelect<{ id: string; version: number }>("posts", `select=id,version&id=eq.${it.post_id}`);
        await reviewOnTelegram(post.id, post.version);
        await dbUpdateWhere("content_plan_items", `id=eq.${it.id}`, { status: "em_analise", updated_at: now() });
      }
      return reply(200, { sent: family.length });
    }

    if (body.action === "fail") {
      const error = String(body.error ?? "erro desconhecido").slice(0, 900);
      const final = item.attempts >= item.max_attempts;
      const correction = isRework(item);
      // a correcao guarda o pedido na nota ate a ultima tentativa
      const note = correction && !final ? item.note : `Automação: ${error}`;
      await dbUpdateWhere("content_plan_items", `id=eq.${item.id}`, { status: final ? "falhou" : "na_fila", note, updated_at: now() });
      if (final) {
        const what = actionOf(item)
          ? `aplicar ${NAIA_ACTIONS[actionOf(item)!.action]} (${actionOf(item)!.level})`
          : correction
          ? `corrigir a foto (pedido: “${(item.note ?? "").slice(CORRECTION_PREFIX.length, CORRECTION_PREFIX.length + 80)}”)`
          : `gerar a foto do plano: “${item.prompt.slice(0, 80)}”`;
        await notify(`⚠️ Não consegui ${what} depois de ${item.attempts} tentativa(s).\nMotivo: ${error.slice(0, 200)}`);
      }
      return reply(200, { status: final ? "falhou" : "na_fila" });
    }

    return reply(400, { detail: "Ação desconhecida." });
  } catch (e) {
    if (e instanceof Problem) return reply(e.status, { detail: e.message });
    return reply(500, { detail: e instanceof Error ? e.message : String(e) });
  }
}
