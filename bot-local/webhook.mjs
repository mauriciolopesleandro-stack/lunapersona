// Aponta os bots do Telegram de uma persona para um endereco (PC, Oracle ou Vercel).
//   node bot-local/webhook.mjs <endereco> [persona] [--ver]
//   --ver   so mostra para onde cada bot aponta hoje (nao muda nada)
//   --aprovacao  tambem aponta o bot de aprovacao (padrao: so o de vendas)
// Ex.: node bot-local/webhook.mjs https://leandrolopes.tail5ce6a0.ts.net cleuza
//      node bot-local/webhook.mjs https://luna-ai-studio-frontend.vercel.app cleuza  (volta p/ Vercel)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const envFile = process.env.BOT_ENV_FILE || path.join(root, ".secrets", "bot-local.env");
for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const args = process.argv.slice(2);
const onlyShow = args.includes("--ver");
const [base, who = "cleuza"] = args.filter((a) => !a.startsWith("--"));
const buildDir = process.env.BOT_BUILD_DIR || path.join(root, "frontend", ".bot-build", "api");
const load = (f) => import(pathToFileURL(path.join(buildDir, f)).href);
const { runAs } = await load("_persona.js");
const { salesToken, registerSalesWebhook } = await load("_sales_bot.js");
const { telegramConfig, telegram } = await load("_telegram.js");
const { registerWebhook } = await load("_tg_review.js");

await runAs(who, async () => {
  const sales = await salesToken();
  const review = (await telegramConfig()).token;
  for (const [name, token] of [["vendas", sales], ["aprovacao", review]]) {
    if (!token) {
      console.log(`${name}: sem token salvo para ${who}`);
      continue;
    }
    const info = await telegram(token, "getWebhookInfo");
    console.log(`${name}: hoje -> ${info.url || "(nenhum)"}  pendentes=${info.pending_update_count}${info.last_error_message ? `  ultimo erro: ${info.last_error_message}` : ""}`);
  }
  if (onlyShow) return;
  if (!base || !/^https:\/\//.test(base)) throw new Error("Passe o endereco https:// do servidor.");
  const url = base.replace(/\/+$/, "");
  // --se-preciso: so troca se o bot ainda nao aponta para este endereco
  // (o PC roda isto a cada 5 min; evita chamar o Telegram a toa)
  if (args.includes("--se-preciso") && sales) {
    const now = (await telegram(sales, "getWebhookInfo")).url || "";
    if (now.startsWith(url)) {
      console.log("ja aponta para este endereco; nada a fazer");
      return;
    }
  }
  if (sales) {
    await registerSalesWebhook(sales, url);
    console.log(`vendas: agora -> ${url}`);
  }
  // 07/12: o bot de aprovacao fica na Vercel (so ela abre a conexao do Instagram);
  // o PC so cuida dele com --aprovacao
  if (review && args.includes("--aprovacao")) {
    await registerWebhook(review, url);
    console.log(`aprovacao: agora -> ${url}`);
  }
});
