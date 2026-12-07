// Bot de vendas fora da Vercel (07/12/2026): roda o MESMO codigo de frontend/api
// (compilado em frontend/.bot-build pelo tsconfig.bot.json) num servidor Node comum.
// Serve no PC (Tailscale Funnel) e na Oracle (reserva). Nada do site muda.
//
// So atende as rotas que o Telegram e os pagamentos chamam; o resto do estudio
// (painel, login, etc.) continua so na Vercel.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// Configuracao: .secrets/bot-local.env (fora do git). Formato CHAVE=valor.
function loadEnv(file) {
  if (!fs.existsSync(file)) return false;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return true;
}
const envFile = process.env.BOT_ENV_FILE || path.join(root, ".secrets", "bot-local.env");
if (!loadEnv(envFile)) {
  console.error(`Falta a configuracao: ${envFile} (rode bot-local\\configurar.ps1)`);
  process.exit(1);
}
for (const k of ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "TOKEN_ENCRYPTION_KEY"]) {
  if (!process.env[k]) {
    console.error(`Falta ${k} em ${envFile}`);
    process.exit(1);
  }
}

const buildDir = process.env.BOT_BUILD_DIR || path.join(root, "frontend", ".bot-build", "api");
const { default: handler } = await import(pathToFileURL(path.join(buildDir, "studio.js")).href);

// Rotas liberadas para fora (as mesmas que o Telegram/pagamentos usam na Vercel).
const ALLOWED = new Set(["telegram-hook", "sales-hook", "sales-pix", "sales-intl", "ref-forward"]);
function routeOf(url) {
  const r = url.searchParams.get("r");
  if (r) return r;
  if (/\/telegram\/webhook(\/[a-z0-9-]+)?$/.test(url.pathname)) return "telegram-hook";
  if (/\/vendas\/telegram(\/[a-z0-9-]+)?$/.test(url.pathname)) return "sales-hook";
  return "";
}

const PORT = Number(process.env.BOT_PORT || 8787);
const started = new Date().toISOString();
let served = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname === "/saude") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, started, served, host: process.env.BOT_HOST_NAME || "pc" }));
    return;
  }
  const route = routeOf(url);
  if (!ALLOWED.has(route)) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  served++;
  const t0 = Date.now();
  // mesmo limite da Vercel (60 s): o Telegram reenvia se demorar demais
  const timer = setTimeout(() => {
    if (!res.headersSent) {
      res.statusCode = 504;
      res.end();
    }
  }, 60_000);
  try {
    await handler(req, res);
  } catch (e) {
    console.error(new Date().toISOString(), route, "erro:", e?.message || e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end();
    }
  } finally {
    clearTimeout(timer);
    console.log(new Date().toISOString(), route, res.statusCode, `${Date.now() - t0}ms`);
  }
});

server.listen(PORT, process.env.BOT_LISTEN || "127.0.0.1", () => {
  console.log(`Bot local no ar: http://${process.env.BOT_LISTEN || "127.0.0.1"}:${PORT} (saude: /saude)`);
});

// Porta interna (so este PC, NAO vai para o Funnel): o robo da Naiaflow (r=worker).
// O worker confere a chave do robo (Bearer) como na Vercel.
const INTERNAL_PORT = Number(process.env.BOT_INTERNAL_PORT || 8788);
if (INTERNAL_PORT) {
  http
    .createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://local");
      const route = routeOf(url);
      if (route !== "worker" && url.pathname !== "/saude") {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      if (url.pathname === "/saude") {
        res.end('{"ok":true,"interno":true}');
        return;
      }
      try {
        await handler(req, res);
      } catch (e) {
        console.error(new Date().toISOString(), "worker erro:", e?.message || e);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end();
        }
      }
    })
    .listen(INTERNAL_PORT, "127.0.0.1", () => console.log(`Porta do robo: http://127.0.0.1:${INTERNAL_PORT}`));
}
