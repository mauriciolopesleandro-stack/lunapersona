// Aponta o robo do PC (worker/luna_worker.py) para o servidor local em vez da Vercel.
//   node bot-local/robo-config.mjs local    -> guarda o luna-worker.env da Vercel e grava o do PC
//   node bot-local/robo-config.mjs vercel   -> volta o luna-worker.env da Vercel (quando ela voltar)
// A chave do robo (WORKER_TOKEN) e derivada da TOKEN_ENCRYPTION_KEY; a do PC e outra,
// por isso o arquivo do PC e gerado aqui. Nada e impresso (so "ok").
import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const envFile = path.join(root, ".secrets", "bot-local.env");
for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
}
const workerEnv = path.join(root, "worker", "luna-worker.env");
const vercelCopy = path.join(root, "worker", "luna-worker.env.vercel");
const mode = process.argv[2];

if (mode === "vercel") {
  if (!fs.existsSync(vercelCopy)) throw new Error("Nao achei worker/luna-worker.env.vercel");
  fs.copyFileSync(vercelCopy, workerEnv);
  console.log("ok: robo aponta para a Vercel de novo");
  process.exit(0);
}
if (mode !== "local") throw new Error("use: local | vercel");

const current = fs.readFileSync(workerEnv, "utf8");
// guarda o original da Vercel uma vez so (nunca sobrescreve a copia)
if (!/127\.0\.0\.1:8788/.test(current) && !fs.existsSync(vercelCopy)) fs.writeFileSync(vercelCopy, current);

const build = path.join(root, "frontend", ".bot-build", "api");
const { runAs } = await import(pathToFileURL(path.join(build, "_persona.js")).href);
const { storeGet } = await import(pathToFileURL(path.join(build, "_store.js")).href);
const gens = {};
for (const p of ["luna", "cleuza"]) gens[p] = await runAs(p, async () => (await storeGet("luna:worker-gen").catch(() => null)) ?? "1");
if (gens.luna !== gens.cleuza) console.log(`aviso: geracao diferente (luna=${gens.luna}, cleuza=${gens.cleuza}); vale a da luna`);
const token = createHmac("sha256", process.env.TOKEN_ENCRYPTION_KEY).update(`luna-worker-v1|${gens.luna}`).digest("base64url");

const keep = fs
  .readFileSync(fs.existsSync(vercelCopy) ? vercelCopy : workerEnv, "utf8")
  .split(/\r?\n/)
  .filter((l) => l.trim() && !/^\s*(STUDIO_URL|WORKER_TOKEN)\s*=/.test(l));
fs.writeFileSync(
  workerEnv,
  [
    "# 07/12/2026: Vercel pausada -> robo fala com o servidor do PC (bot-local). Original em luna-worker.env.vercel",
    "STUDIO_URL=http://127.0.0.1:8788",
    `WORKER_TOKEN=${token}`,
    ...keep,
    "",
  ].join("\n"),
);
console.log("ok: robo aponta para o PC (127.0.0.1:8788)");
