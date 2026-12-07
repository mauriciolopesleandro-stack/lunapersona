// Conecta o app do Fanvue a conta da Cleuza (OAuth 2.0 + PKCE, uma vez so).
//   node bot-local/fanvue-conectar.mjs          -> abre a autorizacao e guarda o token
//   node bot-local/fanvue-conectar.mjs --teste  -> so le o perfil (GET /users/me), nao posta nada
// Credenciais: .secrets/fanvue.env (bot-local/fanvue-configurar.ps1).
// Token: .secrets/fanvue-token.json (refresh_token; fica so no PC, fora do git).
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { exec } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".secrets", "fanvue.env");
const tokenFile = path.join(root, ".secrets", "fanvue-token.json");
for (const l of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].trim();
}
const ID = process.env.FANVUE_CLIENT_ID;
const SECRET = process.env.FANVUE_CLIENT_SECRET;
const REDIRECT = process.env.FANVUE_REDIRECT || "http://127.0.0.1:8790/callback";
const API = "https://api.fanvue.com";
const VERSION = "2025-06-26";
const SCOPES = ["openid", "offline_access", "offline", "read:self", "write:post", "write:media", "read:media"];

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function token(params) {
  const r = await fetch("https://auth.fanvue.com/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${ID}:${SECRET}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`token ${r.status}: ${j.error || ""} ${j.error_description || ""}`);
  fs.writeFileSync(tokenFile, JSON.stringify({ ...j, obtained_at: Date.now() }, null, 1));
  return j;
}

export async function accessToken() {
  const t = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
  if (Date.now() < t.obtained_at + (Number(t.expires_in) - 120) * 1000) return t.access_token;
  return (await token({ grant_type: "refresh_token", refresh_token: t.refresh_token })).access_token;
}

async function me() {
  const r = await fetch(`${API}/users/me`, { headers: { Authorization: `Bearer ${await accessToken()}`, "X-Fanvue-API-Version": VERSION } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`users/me ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}

const isMain = path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url);
if (!isMain) {
  // importado pelo fanvue-publicar.mjs: so exporta accessToken()
} else if (process.argv.includes("--teste")) {
  const u = await me();
  console.log(`ok: conectado como @${u.handle} (${u.displayName}); posts=${u.contentCounts?.postCount} assinantes=${u.fanCounts?.subscribersCount}`);
} else {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  const url =
    "https://auth.fanvue.com/oauth2/auth?" +
    new URLSearchParams({ client_id: ID, response_type: "code", redirect_uri: REDIRECT, scope: SCOPES.join(" "), state, code_challenge: challenge, code_challenge_method: "S256" });
  const port = Number(new URL(REDIRECT).port || 80);
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, REDIRECT);
    if (u.pathname !== new URL(REDIRECT).pathname) return res.end();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    try {
      if (u.searchParams.get("error")) throw new Error(u.searchParams.get("error_description") || u.searchParams.get("error"));
      if (u.searchParams.get("state") !== state) throw new Error("state diferente");
      await token({ grant_type: "authorization_code", code: u.searchParams.get("code"), redirect_uri: REDIRECT, code_verifier: verifier });
      const who = await me();
      res.end(`<h2>Fanvue conectado: @${who.handle} ✅</h2><p>Pode fechar esta aba.</p>`);
      console.log(`ok: conectado como @${who.handle}`);
    } catch (e) {
      res.end(`<h2>Nao deu certo</h2><p>${String(e.message).replace(/</g, "&lt;")}</p>`);
      console.error("erro:", e.message);
      process.exitCode = 1;
    }
    setTimeout(() => srv.close(), 500);
  });
  srv.listen(port, "127.0.0.1", () => {
    fs.writeFileSync(path.join(root, ".secrets", "fanvue-auth-url.txt"), url);
    console.log("Aguardando a autorizacao (abra o endereco em .secrets/fanvue-auth-url.txt, logado como a Cleuza)...");
    if (process.argv.includes("--abrir")) exec(`start "" "${url}"`);
  });
  setTimeout(() => { console.error("tempo esgotado (10 min)"); process.exit(1); }, 600_000).unref();
}
