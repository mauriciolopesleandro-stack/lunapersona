// Sobe no Fanvue (post para assinantes) cada +18 da Cleuza que foi postado no canal VIP.
//   node bot-local/fanvue-publicar.mjs            -> roda uma vez (o vigia chama a cada 5 min)
//   node bot-local/fanvue-publicar.mjs --ver      -> so mostra o que subiria (nao posta nada)
//   node bot-local/fanvue-publicar.mjs --ligar    -> liga: a partir de agora, so posts NOVOS
//   node bot-local/fanvue-publicar.mjs --desligar -> desliga (nada sobe)
//   node bot-local/fanvue-publicar.mjs --post <id> -> sobe um post especifico (teste)
// Fonte: tabela posts (Telegram +18 publicado, persona cleuza) + arquivos em cleuza/<local_path>.
// Estado: .secrets/fanvue-estado.json { ligado, desde, feitos: {postId: fanvuePostUuid} }.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accessToken } from "./fanvue-conectar.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const l of fs.readFileSync(path.join(root, ".secrets", "bot-local.env"), "utf8").split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
}
const SB = process.env.SUPABASE_URL;
const SBH = { apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}` };
const API = "https://api.fanvue.com";
const VERSION = "2025-06-26";
const stateFile = path.join(root, ".secrets", "fanvue-estado.json");
const args = process.argv.slice(2);
const log = (...a) => console.log(new Date().toISOString(), ...a);

const loadState = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { ligado: false, desde: null, feitos: {} });
const saveState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 1));

async function fv(p, init = {}) {
  const r = await fetch(API + p, {
    ...init,
    headers: { Authorization: `Bearer ${await accessToken()}`, "X-Fanvue-API-Version": VERSION, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${init.method || "GET"} ${p} -> ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : {};
}

// Legenda em ingles (o publico do Fanvue e gringo). Sem IA: frases fixas, adultas,
// sem nenhuma palavra que remeta a idade jovem.
const CAPTIONS = [
  "Just for my subscribers 🔥 Do you like what you see? 😏",
  "Brazilian mature woman, zero filter 💋 Which one is your favorite?",
  "I was thinking about you when I took these… 😈🔥",
  "Fresh from my bed to your screen 🛏️💋",
  "Real curves, real attitude 🇧🇷🔥 Tell me what you'd do…",
  "A little private show, only for you 😘",
  "Couldn't wait to share these with you 💋🔥",
];
const caption = (postId) => CAPTIONS[parseInt(postId.replace(/-/g, "").slice(0, 6), 16) % CAPTIONS.length];

async function upload(file) {
  const buf = fs.readFileSync(file);
  const isVideo = /\.(mp4|mov|webm)$/i.test(file);
  const s = await fv("/media/uploads", {
    method: "POST",
    body: JSON.stringify({ name: path.basename(file), filename: path.basename(file), mediaType: isVideo ? "video" : "image", sizeBytes: buf.length }),
  });
  const total = s.totalParts ?? Math.ceil(buf.length / s.partSize);
  const signed = await fv(`/media/uploads/${encodeURIComponent(s.uploadId)}/parts/urls?from=1&to=${total}`);
  const parts = [];
  for (const { partNumber, url } of signed.parts) {
    const start = (partNumber - 1) * s.partSize;
    const put = await fetch(url, { method: "PUT", body: buf.subarray(start, Math.min(start + s.partSize, buf.length)) });
    if (!put.ok) throw new Error(`parte ${partNumber}: ${put.status}`);
    parts.push({ PartNumber: partNumber, ETag: put.headers.get("etag") ?? "" });
  }
  await fv(`/media/uploads/${encodeURIComponent(s.uploadId)}`, { method: "PATCH", body: JSON.stringify({ parts }) });
  for (let i = 0; i < 60; i++) {
    const m = await fv(`/media/${s.mediaUuid}`);
    if (m.status === "ready") return s.mediaUuid;
    if (m.status === "error") throw new Error(`midia recusada pelo Fanvue: ${m.errorReason || "?"}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error("midia ainda processando depois de 5 min");
}

async function posts(where) {
  const q = `select=id,published_at,flags,post_media(position,media_assets(local_path,kind))&network=eq.telegram&persona=eq.cleuza&status=eq.publicado&${where}&order=published_at.asc&limit=1000`; // 18/12/2026: era 10 e os posts depois do 10o nunca subiam
  const r = await fetch(`${SB}/rest/v1/posts?${q}`, { headers: SBH });
  if (!r.ok) throw new Error(`supabase ${r.status}`);
  return (await r.json()).filter((p) => p.flags?.adultDest?.channel);
}

const files = (p) =>
  p.post_media
    .sort((a, b) => a.position - b.position)
    .map((m) => path.join(root, "cleuza", m.media_assets.local_path || ""))
    .filter((f) => /\.(jpe?g|png|webp|mp4|mov|webm)$/i.test(f));

async function publish(p, state) {
  const list = files(p);
  const missing = list.filter((f) => !fs.existsSync(f));
  if (!list.length || missing.length) throw new Error(`arquivo nao encontrado no PC: ${missing[0] || "(sem midia)"}`);
  const uuids = [];
  for (const f of list) uuids.push(await upload(f));
  const post = await fv("/posts", { method: "POST", body: JSON.stringify({ text: caption(p.id), mediaUuids: uuids, audience: "subscribers" }) });
  state.feitos[p.id] = post.uuid || post.id || "ok";
  saveState(state);
  log(`Fanvue: post ${p.id} subiu (${uuids.length} midia(s))`);
}

const state = loadState();
if (args.includes("--ligar")) {
  saveState({ ...state, ligado: true, desde: state.desde || new Date().toISOString() });
  console.log("ligado: os proximos +18 aprovados para o canal vao para o Fanvue");
} else if (args.includes("--desligar")) {
  saveState({ ...state, ligado: false });
  console.log("desligado");
} else if (args.includes("--pasta")) {
  // post pronto do lote manual (cleuza/fanvue/posts/<pasta>): fotos + legenda.txt
  const dir = path.resolve(args[args.indexOf("--pasta") + 1]);
  const key = `pasta:${path.basename(dir)}`;
  if (state.feitos[key]) throw new Error(`${path.basename(dir)} ja subiu no Fanvue`);
  const txt = fs.readFileSync(path.join(dir, "legenda.txt"), "utf8");
  const text = (txt.split(/Legenda \(copiar e colar\):\s*/i)[1] || "").trim();
  if (!text) throw new Error("legenda.txt sem a legenda");
  const media = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp|mp4|mov)$/i.test(f)).sort().map((f) => path.join(dir, f));
  const uuids = [];
  for (const f of media) uuids.push(await upload(f));
  const audience = args.includes("--gratis") ? "followers-and-subscribers" : "subscribers";
  const body = { text, mediaUuids: uuids, audience };
  // --agendar 2026-12-08T15:00:00Z  |  --preco 7  (PPV em dolares; o Fanvue pede centavos, minimo 300)
  if (args.includes("--agendar")) body.publishAt = new Date(args[args.indexOf("--agendar") + 1]).toISOString();
  if (args.includes("--preco")) body.price = Math.round(Number(args[args.indexOf("--preco") + 1]) * 100);
  const post = await fv("/posts", { method: "POST", body: JSON.stringify(body) });
  state.feitos[key] = post.uuid || post.id || "ok";
  saveState(state);
  log(`Fanvue: ${path.basename(dir)} ok (${uuids.length} foto(s), ${audience}${body.price ? `, PPV US$ ${body.price / 100}` : ""}${body.publishAt ? `, agendado ${body.publishAt}` : ""})`);
} else if (args.includes("--post")) {
  const id = args[args.indexOf("--post") + 1];
  const [p] = await posts(`id=eq.${id}`);
  if (!p) throw new Error("post nao encontrado (precisa ser +18 da Cleuza ja publicado no canal)");
  if (state.feitos[p.id]) throw new Error("esse post ja subiu no Fanvue");
  await publish(p, state);
} else {
  const since = state.desde || new Date().toISOString();
  const todo = (await posts(`published_at=gt.${since}`)).filter((p) => !state.feitos[p.id]);
  if (args.includes("--ver") || !state.ligado) {
    console.log(`${state.ligado ? "ligado" : "DESLIGADO"}; ${todo.length} post(s) para subir:`);
    for (const p of todo) console.log(" ", p.id, p.published_at, files(p).length, "arquivo(s)", "|", caption(p.id));
  } else {
    for (const p of todo) {
      try {
        await publish(p, state);
      } catch (e) {
        log(`Fanvue: falhou o post ${p.id}: ${e.message}`);
        process.exitCode = 1;
        break; // tenta de novo na proxima rodada (5 min)
      }
    }
  }
}
