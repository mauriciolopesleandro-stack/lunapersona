import { useEffect, useMemo, useState } from "react";
import { putSignedUpload } from "./cloud";
import { Icon } from "./Icon";
import { Modal, Thumb } from "./shared";
import { useStudio, type Item } from "./store";

// Vendas (+18): o bot de vendas que os fas abrem no Telegram, o Pix
// (PushinPay), os pacotes (ensaio, album e VIP por assinatura) com o conteudo
// de cada um e os numeros de fas e vendas. As fotos dos pacotes saem da pasta do PC, sobem
// uma vez para o Telegram (o estudio guarda so o codigo do arquivo) e a copia
// temporaria e apagada.

export interface Product {
  id: string;
  slug: string;
  kind: "ensaio" | "album" | "vip";
  title: string;
  description: string;
  price_cents: number;
  period_days: number;
  billing: "avulso" | "mensal";
  active: boolean;
  media: { media_id: string; kind: "photo" | "video"; path: string | null }[];
}
export interface Cta {
  enabled: boolean;
  hours: number[];
  hour: number;
  welcome: string;
  pixReminder: string;
  daily: string[];
  renewal: string[];
  renewalGrace: string;
  // 23/11: fa de fora recebe em ingles; 1 por dia; para depois de N dias sem tocar
  welcomeEn: string;
  dailyEn: string[];
  titlesEn: Record<string, string>;
  oncePerDay: boolean;
  stopAfterDays: number;
}

export interface Status {
  storeReady: boolean;
  tokenSet: boolean;
  bot: string | null;
  connected: boolean;
  adminStarted: boolean;
  channel: string | null;
  products: Product[];
  fans: { total: number; adults: number; optedOut: number; blocked: number; today: number };
  // estudo do publico (23/11): lingua do app do Telegram de cada fa novo e Brasil/fora
  study?: { langs: { code: string; fans: number }[]; brasil: number; fora: number } | null;
  // meta do ano (23/11): R$ 10 mil de 01/11 a 31/12, Luna + Cleuza
  goal?: { target: number; cents: number; sales: number; daysLeft: number } | null;
  pix: { configured: boolean; env: "producao" | "sandbox" };
  sales: { count30: number; total30: number; pending: number; starsCount30?: number; stars30?: number; intlCount30?: number; intl30?: number };
  vipPosts: { media_id: string; path: string | null }[]; // arquivos da pasta do VIP ja postados no canal
  // publicacoes do Chat +18: entram nos pacotes ao aprovar e no canal no horario
  chat18?: { post_id: string; status: string; scheduled_at: string | null; channel: boolean; packs: string[]; media: { media_id: string; path: string | null }[] }[];
  previews: { media_id: string; kind: "photo" | "video"; path: string | null; text: string }[]; // previas das mensagens (CTA) e a chamada de cada uma
  // arquivos novos das pastas esperando a aprovacao no Telegram, e os recusados la
  folderPending?: { media_id: string; target: "pack" | "vip" | "previa"; product_id: string | null; text?: string }[];
  folderRejected?: { media_id: string; target: "pack" | "vip" | "previa" }[];
  cta: Cta;
  // gateway "estrelas": amount_cents sao estrelas do Telegram, nao centavos
  orders: { id: string; status: string; amount_cents: number; created_at: string; paid_at: string | null; access_until: string | null; product: string; fan: string; fan_id?: string; note: string | null; gateway?: string | null }[];
  vipMembers: { fan: string; until: string }[]; // quem esta no canal VIP agora (vencido ha ate 3 dias ainda conta)
  channelMembers: number | null; // o Telegram conta os membros do canal VIP (com os administradores)
  promo: Promo;
  stars?: { enabled: boolean; prices: Record<string, number>; suggested: Record<string, number> }; // estrelas do Telegram (fora do Brasil)
  // pagamento internacional (NOWPayments): precos em centavos de dolar; as chaves nunca vem
  intl?: { enabled: boolean; configured: boolean; apiKeySet: boolean; ipnSecretSet: boolean; prices: Record<string, number>; suggested: Record<string, number> };
  // chamada para quem gerou o pagamento e nao pagou (22/11)
  chamada?: Chamada | null;
  callVideo?: CallVideoStatus | null;
  cardLink?: string | null; // cartao pelo Tribute (27/11)
  cardPrice?: string;
  fanvueLink?: string | null;
  fanvuePrice?: string;
  cardProducts?: Record<string, { link: string; price: string }>; // avulsos no cartao (30/11)
  brinde?: { kind: string; at: string; until?: string | null } | null; // brinde dos 1.000 seguidores (29/11)
  recover?: Recover | null; // recuperar pagamento abandonado (05/12)
  bumpUpsell?: { bump: boolean; upsell: boolean } | null; // order bump e upsell (05/12)
}
interface Recover {
  enabled: boolean;
  firstPt: string;
  firstEn: string;
  secondPt: string;
  secondEn: string;
}
interface Chamada {
  id: string;
  status: "pronta" | "enviando" | "feita" | "cancelada";
  created_at: string;
  total: number;
  done: number;
  sent: number;
  blocked: number;
  failed: number;
  error: string | null;
  example: { pt: string; en: string } | null;
}

// lingua do app do Telegram (language_code) -> nome
const LANG_NAMES: Record<string, string> = {
  pt: "português", en: "inglês", es: "espanhol", fa: "persa (Irã)", ar: "árabe", hi: "hindi (Índia)", ur: "urdu (Paquistão)", uz: "uzbeque",
  ru: "russo", tr: "turco", id: "indonésio", de: "alemão", fr: "francês", it: "italiano", bn: "bengali", ms: "malaio", uk: "ucraniano",
  kk: "cazaque", az: "azerbaijano", he: "hebraico", nl: "holandês", pl: "polonês", ko: "coreano", ja: "japonês", zh: "chinês", th: "tailandês", vi: "vietnamita",
};

const CHAMADA_STATUS: Record<Chamada["status"], string> = {
  pronta: "esperando você enviar",
  enviando: "enviando aos poucos",
  feita: "enviada",
  cancelada: "cancelada",
};

interface CallVideoStatus {
  video: { link: string; kind: string; at: string } | null;
  broadcast: { startedAt: string; doneAt?: string; sent?: number; blocked?: number; failed?: number; pending: number; textPt: string; textEn: string } | null;
  defaults: { pt: string; en: string };
}

function BrindePanel({ brinde, busy, run }: { brinde: { kind: string; at: string; until?: string | null }; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  return (
    <section className="st-panel st-settings">
      <h2>🎁 Brinde ligado</h2>
      <p className="st-hint">
        Quem confirma +18 no bot (ou já é fã e abre o link t.me/…?start=brinde) recebe uma vez o {brinde.kind === "video" ? "vídeo" : "foto"} de brinde, sem borrão,
        com o botão “Quero ver mais”: os pacotes só aparecem quando ele toca. Ligado em {new Date(brinde.at).toLocaleString("pt-BR")}
        {brinde.until ? `, vale até ${new Date(brinde.until).toLocaleString("pt-BR")} (depois some sozinho)` : ", sem prazo"}.
      </p>
      <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("brinde-clear", { action: "brinde-clear" }, "Brinde desligado.")}>
        {busy === "brinde-clear" ? "Desligando..." : "Desligar brinde"}
      </button>
    </section>
  );
}

// Video da chamada (24/11): vai na boas-vindas de todo fa novo e, uma vez, para todos que ja entraram.
function CardProductRow({ product, saved, busy, run }: { product: { id: string; title: string }; saved?: { link: string; price: string }; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const [value, setValue] = useState(saved?.link ?? "");
  const [cost, setCost] = useState(saved?.price ?? "");
  const key = `card-product-${product.id}`;
  return (
    <div className="st-row">
      <span style={{ minWidth: 140 }}>{saved ? "✅" : "▫️"} {product.title}</span>
      <input className="st-input" placeholder="https://t.me/tribute/app?startapp=..." value={value} onChange={(e) => setValue(e.target.value)} />
      <input className="st-input" style={{ maxWidth: 110 }} placeholder="$2.99" value={cost} onChange={(e) => setCost(e.target.value)} />
      <button
        type="button"
        className="st-btn"
        disabled={busy !== null || (value.trim() === (saved?.link ?? "") && cost.trim() === (saved?.price ?? ""))}
        onClick={() => run(key, { action: "card-product", product_id: product.id, link: value.trim(), price: cost.trim() }, value.trim() ? "Cartão do pacote ligado." : "Cartão do pacote tirado.")}
      >
        {busy === key ? "Salvando..." : value.trim() ? "Salvar" : "Tirar"}
      </button>
    </div>
  );
}

function CardLinkPanel({ link, price, busy, run, products, cardProducts }: { link: string | null; price: string; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean>; products: { id: string; title: string; billing?: string; active?: boolean }[]; cardProducts: Record<string, { link: string; price: string }> }) {
  const [value, setValue] = useState(link ?? "");
  const [cost, setCost] = useState(price);
  return (
    <section className="st-panel st-settings">
      <h2>💳 Cartão para fãs de fora (Tribute)</h2>
      <p className="st-hint">
        Link da assinatura do canal VIP no Tribute (@tribute no Telegram). O fã de fora vê o botão “💳 Card / Apple Pay / Google Pay — VIP channel” nos pacotes e
        nas formas de pagamento; o Tribute cobra, põe a pessoa no canal e renova todo mês. Apague o link para tirar o botão.
      </p>
      {link ? <p className="st-ok">Botão ligado: {link}</p> : <p className="st-hint">Sem link: o botão não aparece.</p>}
      <div className="st-row">
        <input className="st-input" placeholder="https://t.me/tribute/app?startapp=..." value={value} onChange={(e) => setValue(e.target.value)} />
        <input className="st-input" style={{ maxWidth: 140 }} placeholder="$6.99/month" value={cost} onChange={(e) => setCost(e.target.value)} />
        <button
          type="button"
          className="st-btn st-btn-primary"
          disabled={busy !== null || (value.trim() === (link ?? "") && cost.trim() === price)}
          onClick={() => run("card-link", { action: "card-link", link: value.trim(), price: cost.trim() }, value.trim() ? "Botão do cartão ligado." : "Botão do cartão tirado.")}
        >
          {busy === "card-link" ? "Salvando..." : value.trim() ? "Salvar link" : "Tirar botão"}
        </button>
      </div>
      <h3>Pacotes avulsos no cartão</h3>
      <p className="st-hint">
        Para cada pacote, crie no Tribute um “produto digital” com as fotos/vídeo do pacote e cole o link aqui. O fã de fora vê o botão “💳 … — card $X” nos
        pacotes e na hora de pagar; o Tribute cobra e entrega os arquivos. Apague o link para tirar.
      </p>
      {products.filter((p) => p.billing !== "mensal" && p.active !== false).map((p) => (
        <CardProductRow key={p.id} product={p} saved={cardProducts[p.id]} busy={busy} run={run} />
      ))}
    </section>
  );
}

// 04/12: Fanvue para os gringos (cartao de qualquer pais). Sem link o botao nao aparece.
function RecoverPanel({ data, products, busy, run }: { data: Recover; products: Product[]; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<Recover>(data);
  const [pack, setPack] = useState(products[products.length - 1]?.id ?? "");
  const set = (patch: Partial<Recover>) => setDraft((d) => ({ ...d, ...patch }));
  const changed = JSON.stringify({ ...draft, enabled: data.enabled }) !== JSON.stringify(data);
  return (
    <section className="st-panel st-settings">
      <h2>🔁 Recuperar pagamento abandonado</h2>
      <p className="st-hint">
        Automático, para quem tocou em pagar e não pagou (+18, sem bloqueio, sem VIP, sem compra depois). 1º toque: 20 min depois da fatura em
        estrelas, um lembrete com o botão de pagar (o Pix já tem o lembrete dele), no máximo 1 por fã por dia. 2º toque: 20 h depois de qualquer
        pagamento pendente, “guardei pra você” com o preço da Promoção valendo só para ele por 24 h (uma vez por fã a cada 7 dias). Fã de fora recebe
        em inglês com o preço em estrelas. Use {"{nome}"}, {"{pacote}"} e, no 2º toque, {"{de}"} e {"{por}"}.
      </p>
      <p className={data.enabled ? "st-ok" : "st-hint"}>{data.enabled ? "Ligado: os toques saem sozinhos." : "Desligado: nada sai. Teste em você antes de ligar."}</p>
      <label className="st-field">
        <span>1º toque (português)</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.firstPt} onChange={(e) => set({ firstPt: e.target.value })} />
      </label>
      <label className="st-field">
        <span>1º toque (inglês)</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.firstEn} onChange={(e) => set({ firstEn: e.target.value })} />
      </label>
      <label className="st-field">
        <span>2º toque (português)</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.secondPt} onChange={(e) => set({ secondPt: e.target.value })} />
      </label>
      <label className="st-field">
        <span>2º toque (inglês)</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.secondEn} onChange={(e) => set({ secondEn: e.target.value })} />
      </label>
      <div className="st-row">
        <button type="button" className="st-btn" disabled={busy !== null || !changed} onClick={() => run("recover-save", { action: "recover-save", ...draft, enabled: data.enabled }, "Textos salvos.")}>
          {busy === "recover-save" ? "Salvando..." : "Salvar textos"}
        </button>
        <select className="st-input" style={{ maxWidth: 220 }} value={pack} onChange={(e) => setPack(e.target.value)}>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button type="button" className="st-btn" disabled={busy !== null || !pack} onClick={() => run("recover-test", { action: "recover-test", product_id: pack, lang: "pt" }, "Os dois toques chegaram no seu Telegram (bot de vendas).")}>
          {busy === "recover-test" ? "Mandando..." : "🧪 Testar em mim"}
        </button>
        <button type="button" className="st-btn" disabled={busy !== null || !pack} onClick={() => run("recover-test-en", { action: "recover-test", product_id: pack, lang: "en" }, "Os dois toques (inglês) chegaram no seu Telegram.")}>
          {busy === "recover-test-en" ? "Mandando..." : "🧪 Testar (inglês)"}
        </button>
        <button
          type="button"
          className={data.enabled ? "st-btn" : "st-btn st-btn-primary"}
          disabled={busy !== null || changed}
          onClick={() => run("recover-toggle", { action: "recover-save", ...data, enabled: !data.enabled }, data.enabled ? "Recuperação desligada." : "Recuperação ligada.")}
        >
          {busy === "recover-toggle" ? "..." : data.enabled ? "Desligar" : "Ligar"}
        </button>
      </div>
    </section>
  );
}

function BumpPanel({ data, busy, run }: { data: { bump: boolean; upsell: boolean }; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const toggle = (key: "bump" | "upsell") =>
    run(`bump-${key}`, { action: "bump-save", ...data, [key]: !data[key] }, `${key === "bump" ? "Order bump" : "Upsell"} ${data[key] ? "desligado" : "ligado"}.`);
  return (
    <section className="st-panel st-settings">
      <h2>🛒 Order bump e upsell</h2>
      <p className="st-hint">
        Order bump: quando o fã toca no Ensaio (ou no Álbum) pelo menu, antes de cobrar vem a pergunta “leva também o Álbum (ou o Ensaio) por só + R$ 4,90?”
        (fora do Brasil: + ⭐ 75). Um pagamento só; pago, chegam os dois. Upsell: logo depois que o fã paga o Ensaio ou o Álbum (sem VIP), “entra no VIP com
        desconto só nos próximos 10 minutos”, com o preço da Promoção do VIP (no máximo 1 por fã por dia).
      </p>
      <p className={data.bump ? "st-ok" : "st-hint"}>Order bump: {data.bump ? "ligado" : "desligado"}</p>
      <p className={data.upsell ? "st-ok" : "st-hint"}>Upsell do VIP: {data.upsell ? "ligado" : "desligado"}</p>
      <div className="st-row">
        <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("bump-test", { action: "bump-test", lang: "pt" }, "O teste chegou no seu Telegram (bot de vendas).")}>
          {busy === "bump-test" ? "Mandando..." : "🧪 Testar em mim"}
        </button>
        <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("bump-test-en", { action: "bump-test", lang: "en" }, "O teste (inglês) chegou no seu Telegram.")}>
          {busy === "bump-test-en" ? "Mandando..." : "🧪 Testar (inglês)"}
        </button>
        <button type="button" className={data.bump ? "st-btn" : "st-btn st-btn-primary"} disabled={busy !== null} onClick={() => toggle("bump")}>
          {data.bump ? "Desligar order bump" : "Ligar order bump"}
        </button>
        <button type="button" className={data.upsell ? "st-btn" : "st-btn st-btn-primary"} disabled={busy !== null} onClick={() => toggle("upsell")}>
          {data.upsell ? "Desligar upsell" : "Ligar upsell"}
        </button>
      </div>
    </section>
  );
}

function FanvuePanel({ link, price, busy, run }: { link: string | null; price: string; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const [value, setValue] = useState(link ?? "");
  const [cost, setCost] = useState(price);
  return (
    <section className="st-panel st-settings">
      <h2>🌎 Fanvue para fãs de fora</h2>
      <p className="st-hint">
        Link do perfil na Fanvue (ex.: https://www.fanvue.com/cleuzacoroa). O fã de fora vê o botão “💳 Pay by card (Fanvue)” em primeiro lugar nos pacotes e na
        hora de pagar; ele assina e vê o conteúdo lá. Só cole o link depois que a verificação da Fanvue for aprovada (perfil aberto). Apague o link para tirar o botão.
      </p>
      {link ? <p className="st-ok">Botão ligado: {link}</p> : <p className="st-hint">Sem link: o botão não aparece.</p>}
      <div className="st-row">
        <input className="st-input" placeholder="https://www.fanvue.com/cleuzacoroa" value={value} onChange={(e) => setValue(e.target.value)} />
        <input className="st-input" style={{ maxWidth: 140 }} placeholder="$7.99/month" value={cost} onChange={(e) => setCost(e.target.value)} />
        <button
          type="button"
          className="st-btn st-btn-primary"
          disabled={busy !== null || (value.trim() === (link ?? "") && cost.trim() === price)}
          onClick={() => run("fanvue-link", { action: "fanvue-link", link: value.trim(), price: cost.trim() }, value.trim() ? "Botão da Fanvue ligado." : "Botão da Fanvue tirado.")}
        >
          {busy === "fanvue-link" ? "Salvando..." : value.trim() ? "Salvar link" : "Tirar botão"}
        </button>
      </div>
    </section>
  );
}

function CallVideoPanel({ data, busy, run }: { data: CallVideoStatus; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const [link, setLink] = useState("");
  const [textPt, setTextPt] = useState(data.broadcast?.textPt || data.defaults.pt);
  const [textEn, setTextEn] = useState(data.broadcast?.textEn || data.defaults.en);
  const b = data.broadcast;
  const sending = Boolean(b && !b.doneAt);
  return (
    <section className="st-panel st-settings">
      <h2>🎬 Vídeo da chamada</h2>
      <p className="st-hint">
        Cole o link da mensagem do Telegram com o vídeo (ex.: https://t.me/c/1234567890/12). O bot baixa o vídeo (a pessoa recebe o próprio vídeo, não
        o link) e ele passa a ir na boas-vindas de todo fã novo, com a frase e os botões dos pacotes. O bot de vendas precisa estar no canal do link. Mais fácil: mande o vídeo direto para o bot de vendas no seu Telegram e toque em “🎬 Usar na chamada”.
      </p>
      {data.video ? (
        <p className="st-ok">
          Vídeo escolhido em {new Date(data.video.at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} ({data.video.link})
        </p>
      ) : (
        <p className="st-hint">Nenhum vídeo: a boas-vindas usa as prévias de sempre.</p>
      )}
      <div className="st-row">
        <input className="st-input" placeholder="https://t.me/c/.../12" value={link} onChange={(e) => setLink(e.target.value)} />
        <button
          type="button"
          className="st-btn st-btn-primary"
          disabled={busy !== null || !link.trim()}
          onClick={() => run("video-import", { action: "video-import", link }, "Vídeo guardado: ele chegou no seu Telegram e já vai na boas-vindas.")}
        >
          {busy === "video-import" ? "Baixando..." : data.video ? "Trocar vídeo" : "Usar este vídeo"}
        </button>
        {data.video && (
          <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("video-clear", { action: "video-clear" }, "Vídeo tirado: a boas-vindas volta para as prévias.")}>
            Tirar vídeo
          </button>
        )}
      </div>
      {data.video && (
        <>
          <h3>Mandar para todos que já entraram</h3>
          <p className="st-hint">Uma vez para cada fã (+18, sem bloqueio), aos poucos. Fã de fora recebe em inglês; sem saber a língua, os dois. {"{nome}"} vira o nome.</p>
          <label className="st-field">
            Português
            <textarea className="st-input" rows={3} value={textPt} onChange={(e) => setTextPt(e.target.value)} />
          </label>
          <label className="st-field">
            Inglês
            <textarea className="st-input" rows={3} value={textEn} onChange={(e) => setTextEn(e.target.value)} />
          </label>
          {b && (
            <p className={sending ? "st-ok" : "st-hint"}>
              {sending ? `Enviando: ${b.sent ?? 0} receberam, faltam ${b.pending}.` : `Último envio: ${b.sent ?? 0} receberam${b.blocked ? `, ${b.blocked} tinham bloqueado` : ""}${b.failed ? `, ${b.failed} falharam` : ""}.`}
            </p>
          )}
          <div className="st-row">
            <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("video-test", { action: "video-test", textPt, textEn, lang: "pt" }, "Exemplo em português no seu Telegram.")}>
              Ver exemplo
            </button>
            <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("video-test", { action: "video-test", textPt, textEn, lang: "en" }, "Exemplo em inglês no seu Telegram.")}>
              Exemplo em inglês
            </button>
            {sending ? (
              <button type="button" className="st-btn st-btn-danger" disabled={busy !== null} onClick={() => run("video-stop", { action: "video-stop" }, "Envio parado.")}>
                Parar envio
              </button>
            ) : (
              <button
                type="button"
                className="st-btn st-btn-primary"
                disabled={busy !== null || !textPt.trim() || !textEn.trim()}
                onClick={() => run("video-send-all", { action: "video-send-all", textPt, textEn }, "Envio começou: vai aos poucos e o resultado chega no seu Telegram.")}
              >
                Mandar para todos
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ChamadaPanel({ chamada, busy, run }: { chamada: Chamada | null | undefined; busy: string | null; run: (key: string, body: object, done?: string) => Promise<boolean> }) {
  const c = chamada ?? null;
  return (
    <section className="st-panel st-settings">
      <h2>Chamar quem não pagou</h2>
      <p className="st-hint">
        Uma mensagem para quem gerou o pagamento nos últimos 7 dias e não pagou (+18, sem bloqueio, sem compra): prévia borrada, texto da IA na língua
        de cada um (de fora: inglês; Brasil: português; sem saber: as duas) e os botões do pacote que escolheu (cartão, cripto e Pix). No dia da
        promoção os preços e a faixa 🔥 vão junto, e no 1º dia dela o seu Telegram pergunta se quer mandar. Cada fã recebe uma vez. Antes, o exemplo
        chega no seu Telegram.
      </p>
      {c && (
        <p className={c.status === "cancelada" ? "st-hint" : "st-ok"}>
          Última: {new Date(c.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · {c.total} fã(s) · {CHAMADA_STATUS[c.status]}
          {c.status !== "pronta" ? ` · ${c.sent} receberam${c.blocked ? `, ${c.blocked} tinham bloqueado` : ""}${c.failed ? `, ${c.failed} falharam` : ""}` : ""}
          {c.status === "enviando" ? ` (${c.done}/${c.total})` : ""}
        </p>
      )}
      {c?.example && c.status === "pronta" && <p className="st-hint">Exemplo: “{c.example.pt}”</p>}
      {c?.error && <p className="st-sales-warn">{c.error}</p>}
      <div className="st-row">
        <button
          type="button"
          className="st-btn"
          disabled={busy !== null || c?.status === "enviando"}
          onClick={() => run("chamada-prepare", { action: "chamada-prepare" }, "Chamada preparada: o exemplo chegou no seu Telegram.")}
        >
          {busy === "chamada-prepare" ? "Preparando (a IA está escrevendo)..." : "Preparar chamada"}
        </button>
        <button
          type="button"
          className="st-btn"
          disabled={busy !== null || c?.status === "enviando"}
          onClick={() => run("chamada-cartao", { action: "chamada-prepare", kind: "cartao" }, "Chamada do cartão preparada: o exemplo chegou no seu Telegram.")}
        >
          {busy === "chamada-cartao" ? "Preparando..." : "💳 Chamada do cartão (gringos)"}
        </button>
        <button
          type="button"
          className="st-btn"
          disabled={busy !== null || c?.status === "enviando"}
          onClick={() => run("chamada-cartao-br", { action: "chamada-prepare", kind: "cartao-br" }, "Chamada do cartão preparada: o exemplo chegou no seu Telegram.")}
        >
          {busy === "chamada-cartao-br" ? "Preparando..." : "💳 Chamada do cartão (Brasil)"}
        </button>
        {c?.status === "pronta" && c.total > 0 && (
          <button type="button" className="st-btn st-btn-primary" disabled={busy !== null} onClick={() => run("chamada-send", { action: "chamada-send", id: c.id }, "Enviando aos poucos. O resultado chega no seu Telegram.")}>
            {busy === "chamada-send" ? "Ligando..." : `Enviar para ${c.total} fã(s)`}
          </button>
        )}
        {(c?.status === "pronta" || c?.status === "enviando") && (
          <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("chamada-cancel", { action: "chamada-cancel", id: c.id }, "Chamada cancelada.")}>
            Cancelar
          </button>
        )}
      </div>
    </section>
  );
}
export interface Promo {
  enabled: boolean;
  days: number[]; // 0 = domingo
  label: string;
  labelEn?: string; // nome para o fa de fora (23/11)
  prices: Record<string, number>;
  stars?: Record<string, number>; // promocao em estrelas
  usd?: Record<string, number>; // promocao em centavos de dolar
  active: boolean; // valendo agora (horario de Brasilia)
  today: number;
}

const ORDER_STATUS: Record<string, string> = {
  pendente: "Esperando o Pix",
  pago: "Pago (entregando)",
  entregue: "Pago e entregue",
  expirado: "Acesso vencido",
  cancelado: "Cancelado",
};

const kindLabel = (p: Pick<Product, "kind" | "billing">) =>
  p.kind === "vip" ? (p.billing === "mensal" ? "VIP mensal (Pix Recorrente)" : "VIP avulso") : p.kind === "album" ? "Álbum" : "Ensaio";
const PHOTO_MAX = 5 * 1024 * 1024;
const VIDEO_MAX = 20 * 1024 * 1024;

export async function call(body?: object): Promise<Status & { url?: string; path?: string; warning?: string | null }> {
  const r = await fetch("/api/studio?r=sales", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.detail ?? `Erro HTTP ${r.status}`);
  return b;
}

const money = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
function cents(text: string): number | null {
  const n = Number(text.replace(/[^\d,.]/g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

// foto em JPEG ate 5 MB (limite do Telegram por link); video MP4 ate 20 MB
export async function prepare(item: Item): Promise<{ blob: Blob; mime: string }> {
  const blob = await fetch(item.url).then((r) => r.blob());
  if (item.kind === "video") {
    if (blob.type !== "video/mp4") throw new Error(`“${item.title}”: o vídeo precisa ser MP4.`);
    if (blob.size > VIDEO_MAX) throw new Error(`“${item.title}”: o vídeo passa de 20 MB.`);
    return { blob, mime: "video/mp4" };
  }
  if (blob.type === "image/jpeg" && blob.size <= PHOTO_MAX) return { blob, mime: "image/jpeg" };
  const img = await createImageBitmap(blob);
  for (const side of [2560, 2048, 1600]) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.9));
    if (out && out.size <= PHOTO_MAX) return { blob: out, mime: "image/jpeg" };
  }
  throw new Error(`“${item.title}”: não consegui deixar a foto com menos de 5 MB.`);
}

export function SalesPage({ onFolders }: { onFolders: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState<Product | null>(null);
  const [pixToken, setPixToken] = useState("");

  useEffect(() => {
    call()
      .then(setStatus)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  async function run(key: string, body: object, done = "") {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setStatus(await call(body));
      if (done) setNotice(done);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const botLink = status?.bot ? `https://t.me/${status.bot}` : null;

  return (
    <div className="st-sales">
      <div className="st-page-head">
        <div>
          <h1>Vendas</h1>
          <p>O bot de vendas que os fãs abrem no Telegram, os pacotes e quem comprou. Conteúdo só para maiores de 18.</p>
          <p className="st-hint">
            O conteúdo de cada pacote e do canal VIP você controla na aba{" "}
            <button type="button" className="st-link" onClick={onFolders}>
              Telegram
            </button>
            .
          </p>
        </div>
      </div>
      {error && <p className="st-error">{error}</p>}
      {notice && <p className="st-ok">{notice}</p>}
      {!status && !error && <div className="st-empty">Carregando...</div>}

      {status && (
        <>
          <section className="st-panel st-settings">
            <h2>Bot de vendas</h2>
            {status.connected ? (
              <p className="st-ok">
                Ligado{status.bot ? (
                  <>
                    {" "}
                    como{" "}
                    <a href={botLink!} target="_blank" rel="noreferrer">
                      @{status.bot}
                    </a>
                  </>
                ) : null}
                . Os fãs abrem esse bot, confirmam que têm 18 anos e escolhem o pacote.
              </p>
            ) : (
              <ol className="st-steps">
                <li>
                  No Telegram, abra o <strong>@BotFather</strong>, mande <code>/newbot</code> e crie um bot <strong>novo</strong> para os fãs
                  (não use o bot de aprovações).
                </li>
                <li>Cole o token abaixo, salve e toque em Ligar.</li>
              </ol>
            )}
            {!status.connected && (
              <div className="st-row">
                <input
                  type="password"
                  className="st-input"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={status.tokenSet ? "Token salvo (cole outro para trocar)" : "123456789:ABC..."}
                  autoComplete="off"
                  aria-label="Token do bot de vendas"
                />
                <button type="button" className="st-btn" disabled={!token.trim() || busy !== null} onClick={async () => (await run("token", { action: "token", token: token.trim() }, "Token salvo.")) && setToken("")}>
                  {busy === "token" ? "Conferindo..." : "Salvar token"}
                </button>
                <button type="button" className="st-btn st-btn-primary" disabled={!status.tokenSet || busy !== null} onClick={() => run("connect", { action: "connect" }, "Bot de vendas ligado.")}>
                  {busy === "connect" ? "Ligando..." : "Ligar"}
                </button>
              </div>
            )}
            {status.connected && !status.adminStarted && (
              <p className="st-warn">
                Abra o bot de vendas no seu Telegram{botLink ? (
                  <>
                    {" "}
                    (
                    <a href={botLink} target="_blank" rel="noreferrer">
                      @{status.bot}
                    </a>
                    )
                  </>
                ) : null}{" "}
                e toque em <strong>Começar</strong>: é na conversa com você que ele guarda as fotos dos pacotes. Depois recarregue esta página.
              </p>
            )}
            {status.connected && (
              <div className="st-row">
                <button type="button" className="st-btn st-btn-small" disabled={busy !== null || !status.adminStarted} onClick={() => run("test", { action: "test" }, "Mandei o menu dos pacotes no seu Telegram, como o fã vê.")}>
                  Ver como o fã vê
                </button>
                <button
                  type="button"
                  className="st-btn st-btn-small"
                  disabled={busy !== null || !status.adminStarted}
                  title="Compra de verdade por 1 estrela, para testar o pagamento e a entrega (também pelo /teste1 no bot)"
                  onClick={() => run("stars-test", { action: "stars-test" }, "Mandei no seu Telegram a fatura de ⭐ 1: toque em Pagar e veja se o pacote chega.")}
                >
                  🧪 Testar compra (⭐ 1)
                </button>
                <button
                  type="button"
                  className="st-btn st-btn-small"
                  disabled={busy !== null}
                  onClick={() => window.confirm("Desligar o bot de vendas? Os fãs param de ser atendidos.") && run("forget", { action: "forget" }, "Bot de vendas desligado.")}
                >
                  Desligar
                </button>
              </div>
            )}
          </section>

          <section className="st-panel st-settings">
            <h2>Fãs</h2>
            <div className="st-sales-stats">
              <span>
                <b>{status.fans.total}</b> abriram o bot
              </span>
              <span>
                <b>{status.fans.adults}</b> confirmaram 18+
              </span>
              <span>
                <b>{status.fans.today}</b> novos hoje
              </span>
              <span>
                <b>{status.fans.optedOut}</b> pararam as novidades
              </span>
              <span>
                <b>{status.fans.blocked}</b> bloquearam o bot
              </span>
            </div>
            <h3>De onde vem quem entra (desde 23/11)</h3>
            {status.study && (status.study.langs.length > 0 || status.study.brasil + status.study.fora > 0) ? (
              <>
                <p className="st-hint">
                  Na idade: <b>{status.study.brasil}</b> disseram “sou do Brasil” e <b>{status.study.fora}</b> “fora do Brasil”. Língua do app do Telegram (cada fã conta
                  uma vez):
                </p>
                <div className="st-sales-stats">
                  {status.study.langs.map((l) => (
                    <span key={l.code}>
                      <b>{l.fans}</b> {LANG_NAMES[l.code] ?? l.code}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <p className="st-hint">Ainda sem dados: a contagem começa com os fãs que tocarem no bot a partir de agora.</p>
            )}
          </section>

          <section className="st-panel st-settings">
            <h2>Pix (PushinPay)</h2>
            {status.pix.configured ? (
              <>
                <p className="st-ok">
                  Pix ligado{status.pix.env === "sandbox" ? " em modo de teste (sandbox): nenhum pagamento é de verdade" : ""}. O fã recebe o Pix copia-e-cola e, quando o
                  pagamento cai, o bot entrega sozinho.
                </p>
                <div className="st-row">
                  <button
                    type="button"
                    className="st-btn st-btn-small"
                    disabled={busy !== null}
                    onClick={() => window.confirm("Desligar o Pix? Quem tocar num pacote volta a receber “quase pronto”.") && run("pix-forget", { action: "pix-forget" }, "Pix desligado.")}
                  >
                    Desligar o Pix
                  </button>
                </div>
              </>
            ) : (
              <p className="st-hint">
                Ainda não ligado: quem toca num pacote recebe “quase pronto” e você é avisado no seu Telegram. No painel da PushinPay, gere o token da API e cole aqui.
              </p>
            )}
            {!status.pix.configured && (
              <div className="st-row">
                <input
                  type="password"
                  className="st-input"
                  value={pixToken}
                  onChange={(e) => setPixToken(e.target.value)}
                  placeholder="Token da API da PushinPay"
                  autoComplete="off"
                  aria-label="Token da API da PushinPay"
                />
                <button
                  type="button"
                  className="st-btn st-btn-primary"
                  disabled={!pixToken.trim() || busy !== null}
                  onClick={async () => (await run("pix", { action: "pix", token: pixToken.trim(), env: "producao" }, "Pix ligado.")) && setPixToken("")}
                >
                  {busy === "pix" ? "Salvando..." : "Ligar o Pix"}
                </button>
              </div>
            )}
          </section>

          <CtaEditor cta={status.cta} products={status.products.filter((p) => p.active)} previews={status.previews.length} busy={busy} run={run} onFolders={onFolders} />

          {status.connected && <ChamadaPanel chamada={status.chamada} busy={busy} run={run} />}
          {status.connected && status.bumpUpsell && <BumpPanel data={status.bumpUpsell} busy={busy} run={run} />}
          {status.connected && status.recover && <RecoverPanel data={status.recover} products={status.products.filter((p) => p.active)} busy={busy} run={run} />}
          {status.connected && status.brinde && <BrindePanel brinde={status.brinde} busy={busy} run={run} />}
          {status.connected && <FanvuePanel link={status.fanvueLink ?? null} price={status.fanvuePrice ?? "$7.99/month"} busy={busy} run={run} />}
          {status.connected && <CardLinkPanel link={status.cardLink ?? null} price={status.cardPrice ?? "$6.99/month"} busy={busy} run={run} products={status.products} cardProducts={status.cardProducts ?? {}} />}
          {status.connected && status.callVideo && <CallVideoPanel data={status.callVideo} busy={busy} run={run} />}

          <div className="st-sales-products">
            {status.products.map((p) => (
              <ProductCard key={p.id} product={p} channel={status.channel} busy={busy} run={run} onPick={() => setPicking(p)} />
            ))}
          </div>

          <section className="st-panel st-settings">
            <h2>Vendas</h2>
            <div className="st-sales-stats">
              <span>
                <b>{status.sales.count30}</b> vendas em 30 dias
              </span>
              <span>
                <b>R$ {money(status.sales.total30)}</b> recebidos
              </span>
              <span>
                <b>{status.sales.pending}</b> Pix esperando pagamento
              </span>
              {status.intl?.enabled || status.sales.intlCount30 ? (
                <span>
                  <b>US$ {((status.sales.intl30 ?? 0) / 100).toFixed(2)}</b> internacional ({status.sales.intlCount30 ?? 0} venda(s))
                </span>
              ) : null}
              {status.stars?.enabled || status.sales.starsCount30 ? (
                <span>
                  <b>⭐ {status.sales.stars30 ?? 0}</b> em estrelas ({status.sales.starsCount30 ?? 0} venda(s), fora do Brasil)
                </span>
              ) : null}
            </div>
            {status.orders.length === 0 ? (
              <p className="st-hint">Nenhum pedido ainda.</p>
            ) : (
              <ul className="st-sales-orders">
                {status.orders.map((o, i) => (
                  <li key={o.id}>
                    <span>{new Date(o.paid_at ?? o.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
                    <span>
                      {o.fan}
                      {o.status === "pendente" && o.fan_id && status.orders.findIndex((x) => x.fan_id === o.fan_id && x.status === "pendente") === i && (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="st-btn st-btn-small"
                            disabled={busy !== null}
                            title="Manda para o fã um guia de como pagar (estrelas com cartão, cripto em USDT/Litecoin) com os botões do pacote"
                            onClick={() => window.confirm(`Mandar para ${o.fan} o guia de como pagar, com os botões do pacote?`) && run(`help-${o.fan_id}`, { action: "fan-help", fan_id: o.fan_id }, `🆘 Mandei o guia de pagamento para ${o.fan}.`)}
                          >
                            {busy === `help-${o.fan_id}` ? "Mandando..." : "🆘 Ajudar a pagar"}
                          </button>
                        </>
                      )}
                    </span>
                    <span>{o.product}</span>
                    <b>{o.gateway === "estrelas" ? `⭐ ${o.amount_cents}` : o.gateway === "nowpayments" ? `US$ ${(o.amount_cents / 100).toFixed(2)}` : `R$ ${money(o.amount_cents)}`}</b>
                    <span className={o.note ? "st-sales-warn" : ""} title={o.note ?? undefined}>
                      {ORDER_STATUS[o.status] ?? o.status}
                      {o.note ? " ⚠" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {picking && status && (
        <PackPicker
          product={picking}
          adminStarted={status.adminStarted}
          onClose={() => setPicking(null)}
          onDone={(s, n) => {
            setStatus(s);
            setNotice(`${n} arquivo(s) guardado(s) no pacote “${picking.title}”.`);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

// Mensagens que chamam o fa para comprar: boas-vindas, Pix esquecido e a diaria.
function CtaEditor({
  cta,
  products,
  previews,
  busy,
  run,
  onFolders,
}: {
  cta: Cta;
  products: Product[];
  previews: number;
  busy: string | null;
  run: (key: string, body: object, done?: string) => Promise<boolean>;
  onFolders: () => void;
}) {
  const [draft, setDraft] = useState<Cta>(cta);
  const [translating, setTranslating] = useState(false);
  const [translateMsg, setTranslateMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setDraft(cta), [cta]);
  const changed = JSON.stringify(draft) !== JSON.stringify(cta);
  const set = (patch: Partial<Cta>) => setDraft((d) => ({ ...d, ...patch }));
  // a IA traduz as mensagens em portugues (as salvas); o resultado entra no rascunho para conferir
  async function translate() {
    setTranslating(true);
    setTranslateMsg(null);
    try {
      const r = (await call({ action: "cta-translate" })) as unknown as { translated?: { welcomeEn: string; dailyEn: string[]; titlesEn: Record<string, string> } };
      const t = r.translated;
      if (!t) throw new Error("A IA não devolveu a tradução.");
      setDraft((d) => ({
        ...d,
        welcomeEn: t.welcomeEn || d.welcomeEn,
        dailyEn: t.dailyEn.length ? t.dailyEn : d.dailyEn,
        titlesEn: { ...d.titlesEn, ...t.titlesEn },
      }));
      setTranslateMsg({ ok: true, text: `Traduzido: confira as frases em inglês abaixo e toque em “Salvar mensagens”. (${t.dailyEn.length} frase(s))` });
    } catch (e) {
      setTranslateMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTranslating(false);
    }
  }
  return (
    <section className="st-panel st-settings st-cta">
      <h2>Mensagens para os fãs (CTA)</h2>
      <p className="st-hint">
        <b>{"{nome}"}</b> vira o primeiro nome do fã. Cada mensagem vai com uma prévia ({previews} na aba{" "}
        <button type="button" className="st-link" onClick={onFolders}>
          Telegram → Prévias
        </button>
        ) e os botões dos pacotes. Nas mensagens grátis, provoque sem descrever sexo: quem recebe ainda não pagou.
      </p>
      <div className="st-cta-media">
        <div>
          <b>📣 Fotos e vídeos da chamada: {previews}</b>
          <span className="st-hint">
            Adicione aqui (o robô do PC borra as partes íntimas sozinho e a versão borrada chega no Telegram para você aprovar) ou toque em “📣 Usar na chamada (borrar)” numa foto +18 no Telegram.
          </span>
        </div>
        <button type="button" className="st-btn st-btn-primary st-btn-small" onClick={onFolders}>
          Adicionar foto ou vídeo (com borrão)
        </button>
      </div>
      <label className="st-field">
        <span>Boas-vindas (logo depois do “tenho 18”)</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.welcome} onChange={(e) => set({ welcome: e.target.value })} />
      </label>
      <label className="st-field">
        <span>Pix esquecido (20 min depois, se não pagou). {"{pacote}"} vira o nome do pacote.</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.pixReminder} onChange={(e) => set({ pixReminder: e.target.value })} />
      </label>
      <div className="st-row st-row-tight">
        <label className="st-check">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Mensagem diária ligada
        </label>
        {draft.hours.map((hour, i) => (
          <label key={i} className="st-field st-cta-hour">
            <span>{i === 0 ? "às" : "e às"}</span>
            <select
              className="st-input"
              value={hour}
              onChange={(e) => set({ hours: draft.hours.map((h, j) => (j === i ? Number(e.target.value) : h)) })}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </label>
        ))}
        {draft.hours.length > 1 && (
          <button type="button" className="st-btn st-btn-small" onClick={() => set({ hours: draft.hours.slice(0, -1) })}>
            − horário
          </button>
        )}
        {draft.hours.length < 4 && (
          <button type="button" className="st-btn st-btn-small" onClick={() => set({ hours: [...draft.hours, Math.min(23, (draft.hours.at(-1) ?? 18) + 3)] })}>
            + horário
          </button>
        )}
      </div>
      <div className="st-row st-row-tight">
        <label className="st-check">
          <input type="checkbox" checked={draft.oncePerDay} onChange={(e) => set({ oncePerDay: e.target.checked })} />
          Só 1 mensagem por dia (os horários viram tentativas)
        </label>
        <label className="st-field st-cta-hour">
          <span>Parar depois de</span>
          <select className="st-input" value={draft.stopAfterDays} onChange={(e) => set({ stopAfterDays: Number(e.target.value) })}>
            {[0, 3, 5, 7, 10, 14, 21, 30].map((d) => (
              <option key={d} value={d}>
                {d === 0 ? "nunca" : `${d} dias`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="st-hint">
        {draft.oncePerDay ? "No máximo uma por dia (a boas-vindas conta) " : "Uma em cada horário "}
        para quem ainda não é VIP (para com /parar){draft.stopAfterDays ? `; quem não toca em nada no bot há ${draft.stopAfterDays} dias para de receber e volta quando tocar` : ""}.
        Cada fã recebe as frases na ordem abaixo (1, 2, 3…) e, depois da última, volta para a primeira; a prévia pode repetir.
      </p>
      <PhraseList label="Frase" items={draft.daily} onChange={(daily) => set({ daily })} />
      <div className="st-row st-row-tight">
        <button type="button" className="st-btn st-btn-small" onClick={() => set({ daily: [...draft.daily, "Oi {nome}… "] })}>
          <Icon name="plus" size={14} />
          Adicionar frase
        </button>
      </div>

      <h3>🌎 Em inglês (fã de fora do Brasil)</h3>
      <p className="st-hint">
        Na confirmação da idade o fã escolhe “sou do Brasil” ou “fora do Brasil”. Quem é de fora recebe tudo em inglês e os pacotes com o preço em estrelas
        (cartão, Apple Pay, Google Pay) ou em dólar; quem ainda não escolheu (fãs antigos) recebe pela língua do Telegram ou, sem saber, as duas línguas.
      </p>
      <div className="st-row st-row-tight">
        <button type="button" className="st-btn st-btn-small" disabled={translating || busy !== null || changed} title={changed ? "Salve antes de traduzir" : undefined} onClick={translate}>
          {translating ? "Traduzindo (a IA está escrevendo)…" : "✨ Traduzir as mensagens com a IA"}
        </button>
      </div>
      {translateMsg && <p className={translateMsg.ok ? "st-ok" : "st-error"}>{translateMsg.text}</p>}
      <label className="st-field">
        <span>Boas-vindas em inglês</span>
        <textarea className="st-input" rows={3} maxLength={900} value={draft.welcomeEn} onChange={(e) => set({ welcomeEn: e.target.value })} />
      </label>
      <PhraseList label="Frase em inglês" items={draft.dailyEn} onChange={(dailyEn) => set({ dailyEn })} />
      <div className="st-row st-row-tight">
        <button type="button" className="st-btn st-btn-small" onClick={() => set({ dailyEn: [...draft.dailyEn, "Hey {nome}… "] })}>
          <Icon name="plus" size={14} />
          Adicionar frase em inglês
        </button>
      </div>
      {products.length > 0 && (
        <div className="st-plan-rows">
          {products.map((p) => (
            <label key={p.id} className="st-field">
              <span>Nome em inglês de “{p.title}” (vazio: nome padrão)</span>
              <input
                className="st-input"
                maxLength={60}
                value={draft.titlesEn[p.id] ?? ""}
                placeholder={p.kind === "vip" ? "Full VIP: videos + photos every day" : p.kind === "album" ? "Uncensored VIP album" : "Photo set"}
                onChange={(e) => set({ titlesEn: { ...draft.titlesEn, [p.id]: e.target.value } })}
              />
            </label>
          ))}
        </div>
      )}

      <h3>Renovação do VIP</h3>
      <p className="st-hint">
        De 3 dias antes do vencimento até sair do canal (3 dias depois), uma mensagem por dia com uma prévia e o botão “Renovar agora”; no primeiro aviso o Pix
        já vai junto. <b>{"{data}"}</b> vira a data do vencimento e <b>{"{dias}"}</b> quanto falta.
      </p>
      <PhraseList label="Aviso" items={draft.renewal} onChange={(renewal) => set({ renewal })} />
      <div className="st-row st-row-tight">
        <button type="button" className="st-btn st-btn-small" onClick={() => set({ renewal: [...draft.renewal, "{nome}, seu VIP vence em {data}… "] })}>
          <Icon name="plus" size={14} />
          Adicionar aviso
        </button>
      </div>
      <label className="st-field">
        <span>Depois que venceu (ainda no canal). {"{data}"} vira o dia em que ele sai.</span>
        <textarea className="st-input" rows={2} maxLength={900} value={draft.renewalGrace} onChange={(e) => set({ renewalGrace: e.target.value })} />
      </label>

      <div className="st-row">
        <button
          type="button"
          className="st-btn st-btn-small st-btn-primary"
          disabled={!changed || busy !== null}
          onClick={() =>
            run(
              "cta-save",
              {
                action: "cta-save",
                ...draft,
                daily: draft.daily.filter((t) => t.trim()),
                dailyEn: draft.dailyEn.filter((t) => t.trim()),
                renewal: draft.renewal.filter((t) => t.trim()),
                titlesEn: Object.fromEntries(Object.entries(draft.titlesEn).filter(([, t]) => t.trim())),
              },
              "Mensagens salvas."
            )
          }
        >
          Salvar mensagens
        </button>
        <button
          type="button"
          className="st-btn st-btn-small"
          disabled={busy !== null || changed}
          title={changed ? "Salve antes de testar" : undefined}
          onClick={() => run("cta-test", { action: "cta-test" }, "Mandei a mensagem de hoje no seu Telegram, como o fã recebe.")}
        >
          Mandar um teste para mim
        </button>
        <button
          type="button"
          className="st-btn st-btn-small"
          disabled={busy !== null || changed}
          title={changed ? "Salve antes de testar" : undefined}
          onClick={() => run("cta-test-en", { action: "cta-test", lang: "en" }, "Mandei no seu Telegram a mensagem como o fã de fora recebe (em inglês).")}
        >
          Teste em inglês
        </button>
      </div>
    </section>
  );
}

// Lista de frases editaveis (uma caixa por frase, com o x para tirar).
function PhraseList({ label, items, onChange }: { label: string; items: string[]; onChange: (items: string[]) => void }) {
  return (
    <ol className="st-cta-list">
      {items.map((text, i) => (
        <li key={i}>
          <textarea
            className="st-input"
            rows={2}
            maxLength={900}
            value={text}
            aria-label={`${label} ${i + 1}`}
            onChange={(e) => onChange(items.map((t, j) => (j === i ? e.target.value : t)))}
          />
          <button
            type="button"
            className="st-icon-btn"
            aria-label={`Tirar ${label.toLowerCase()} ${i + 1}`}
            disabled={items.length <= 1}
            onClick={() => onChange(items.filter((_, j) => j !== i))}
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ol>
  );
}

function ProductCard({
  product: p,
  channel,
  busy,
  run,
  onPick,
}: {
  product: Product;
  channel: string | null;
  busy: string | null;
  run: (key: string, body: object, done?: string) => Promise<boolean>;
  onPick: () => void;
}) {
  const { items } = useStudio();
  const [title, setTitle] = useState(p.title);
  const [price, setPrice] = useState(money(p.price_cents));
  const [days, setDays] = useState(String(p.period_days));
  const [description, setDescription] = useState(p.description);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const parsed = cents(price);
  const changed = title !== p.title || parsed !== p.price_cents || description !== p.description || Number(days) !== p.period_days;
  const ready = p.kind === "vip" ? Boolean(channel) : p.media.length > 0;

  return (
    <section className="st-panel st-sales-product">
      <div className="st-sales-product-head">
        <span className="st-hint">{kindLabel(p)}</span>
        <label className="st-check">
          <input type="checkbox" checked={p.active} disabled={busy !== null} onChange={(e) => run(`active-${p.id}`, { action: "product", id: p.id, active: e.target.checked })} />
          À venda
        </label>
      </div>
      <label className="st-field">
        <span>Nome</span>
        <input className="st-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="st-sales-pair">
        <label className="st-field">
          <span>Preço (R$)</span>
          <input className="st-input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
        <label className="st-field">
          <span>{p.billing === "mensal" ? "Dias por mensalidade" : "Dias de acesso"}</span>
          <input className="st-input" type="number" min={1} max={366} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
      </div>
      <label className="st-field">
        <span>Descrição</span>
        <textarea className="st-input" rows={2} maxLength={600} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {changed && (
        <button
          type="button"
          className="st-btn st-btn-small st-btn-primary"
          disabled={busy !== null || parsed === null}
          onClick={() =>
            run(`save-${p.id}`, { action: "product", id: p.id, title, description, price_cents: parsed, period_days: Number(days) }, "Pacote salvo.")
          }
        >
          Salvar
        </button>
      )}

      {p.kind === "vip" ? (
        <p className={channel ? "st-hint" : "st-warn"}>
          {channel
            ? `Acesso ao canal “${channel}”, que recebe sozinho o conteúdo +18 que você aprova.${
                p.billing === "mensal" ? " Renova sozinho todo mês pelo Pix; o fã cancela com /cancelar." : " Vencido, o fã sai do canal e recebe o botão de renovar."
              }`
            : "Conecte o canal +18 em Meu perfil → Canal +18: o VIP é o acesso a ele."}
        </p>
      ) : (
        <>
          <p className="st-hint">
            {p.media.length ? `${p.media.length} foto(s)/vídeo(s) no pacote.` : "Pacote vazio: não aparece para os fãs até ter conteúdo."} Depois de pago, o fã
            pode abrir de novo pelo bot durante os dias de acesso.
          </p>
          {p.media.length > 0 && (
            <div className="st-sales-media">
              {p.media.map((m) => {
                const item = byId.get(m.media_id);
                return (
                  <div key={m.media_id} className="st-pick">
                    {item ? <Thumb item={item} /> : <div className="st-thumb st-sales-missing">{m.kind === "video" ? "vídeo" : "foto"}</div>}
                    <button
                      type="button"
                      className="st-icon-btn st-sales-remove"
                      aria-label="Tirar do pacote"
                      disabled={busy !== null}
                      onClick={() => run(`rm-${m.media_id}`, { action: "media-remove", product_id: p.id, media_id: m.media_id })}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <button type="button" className="st-btn st-btn-small" disabled={busy !== null} onClick={onPick}>
            <Icon name="plus" size={14} />
            Colocar fotos e vídeos
          </button>
        </>
      )}
      {!ready && p.active && <p className="st-hint">Ainda não aparece no menu dos fãs.</p>}
      {ready && (
        <button
          type="button"
          className="st-btn st-btn-small"
          disabled={busy !== null}
          title="Cortesia para você: chega no seu Telegram igual a uma compra, sem Pix e sem contar como venda"
          onClick={() =>
            window.confirm(`Liberar “${p.title}” para você, de cortesia? Chega no seu Telegram igual a um fã que pagou (sem Pix, não conta como venda).`) &&
            run(
              `gift-${p.id}`,
              { action: "gift", product_id: p.id },
              p.kind === "vip"
                ? `🎁 Liberei “${p.title}” para você: o convite do canal chegou no seu Telegram, na conversa com o bot de vendas.`
                : `🎁 Liberei “${p.title}” para você: chegou no seu Telegram e fica em 📂 Meus pacotes.`
            )
          }
        >
          🎁 Liberar pra mim
        </button>
      )}
    </section>
  );
}

function PackPicker({ product, adminStarted, onClose, onDone }: { product: Product; adminStarted: boolean; onClose: () => void; onDone: (s: Status, n: number) => void }) {
  const { items } = useStudio();
  const [onlyAdult, setOnlyAdult] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inPack = new Set(product.media.map((m) => m.media_id));
  // so o que ja esta cadastrado no banco (tem id) pode entrar num pacote
  const library = items.filter((i) => i.id && !inPack.has(i.id) && i.display !== "arquivado" && (!onlyAdult || i.rating !== "livre"));

  async function save() {
    setError(null);
    let status: Status | null = null;
    let n = 0;
    try {
      for (const [i, path] of picked.entries()) {
        const item = items.find((x) => x.path === path)!;
        setStep(`Guardando ${i + 1} de ${picked.length}...`);
        const { blob, mime } = await prepare(item);
        const up = await call({ action: "media-url", product_id: product.id, mime_type: mime, size_bytes: blob.size });
        await putSignedUpload(up.url!, blob);
        status = await call({ action: "media-add", product_id: product.id, media_id: item.id, path: up.path });
        n++;
      }
      onDone(status!, n);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep(null);
    }
  }

  return (
    <Modal title={`Conteúdo do pacote “${product.title}”`} onClose={onClose} wide>
      {!adminStarted && <p className="st-warn">Antes, abra o bot de vendas no seu Telegram e toque em Começar.</p>}
      <label className="st-check">
        <input type="checkbox" checked={onlyAdult} onChange={(e) => setOnlyAdult(e.target.checked)} />
        Só fotos e vídeos marcados como +18 ou sensíveis
      </label>
      {library.length === 0 ? (
        <p className="st-hint">Nada para escolher na biblioteca{onlyAdult ? " (tire o filtro para ver tudo)" : ""}.</p>
      ) : (
        <div className="st-picker">
          {library.map((item) => {
            const n = picked.indexOf(item.path);
            return (
              <div key={item.path} className={n >= 0 ? "st-pick on" : "st-pick"}>
                <Thumb item={item} onClick={() => setPicked((p) => (n >= 0 ? p.filter((x) => x !== item.path) : [...p, item.path]))} />
                {n >= 0 && <span className="st-pick-n">{n + 1}</span>}
                <span className="st-pick-name">{item.title}</span>
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="st-error">{error}</p>}
      <div className="st-composer-actions">
        <span className="st-hint">{step ?? `${picked.length} escolhido(s)`}</span>
        <button type="button" className="st-btn st-btn-primary" disabled={!picked.length || step !== null || !adminStarted} onClick={save}>
          Guardar no pacote
        </button>
      </div>
    </Modal>
  );
}
