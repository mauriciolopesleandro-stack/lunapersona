import { dbSelect } from "./_supabase.js";
import { personaId } from "./_persona.js";

// Metas do dia (pedido do administrador, 30/10): todo dia 3 Feed, 3 Stories e
// 1 Reels no Instagram; desde 01/11 tambem 1 post no Canal VIP +18 (Telegram). O painel mostra quanto de cada dia ja esta garantido
// (publicacao criada ou item do plano aprovado na fila do robo), o conteudo novo
// vai sozinho para o proximo horario vazio do formato e o bot avisa as 9h (hoje)
// e as 20h (amanha) o que falta.

export type Goal = "Feed" | "Stories" | "Reels" | "Canal";
// 20/11: plano do mes com 280 creditos (Luna + Cleuza) - 1 Feed por dia (carrossel; a 3a
// foto vira Stories), 3 Stories, 1 Reels (dancinha 2x por semana, foto com zoom nos outros) e 1 Canal.
export const GOALS: Record<Goal, number> = { Feed: 1, Stories: 3, Reels: 1, Canal: 1 };
// horarios padrao de cada formato (os mesmos do Planejamento)
export const GOAL_TIMES: Record<Goal, string[]> = { Feed: ["12:00"], Stories: ["09:00", "13:00", "17:00"], Reels: ["18:00"], Canal: ["22:00"] };
export const GOAL_LABEL: Record<Goal, string> = { Feed: "Feed", Stories: "Stories", Reels: "Reels", Canal: "Canal VIP +18" };
const TZ = "America/Sao_Paulo";
const OFFSET = "-03:00"; // Brasilia (sem horario de verao)
const DAY = 86400_000;

// 08/12 (analise da Meta AI do @joobcoroa, teste de 09 a 15/12): na Cleuza os 5
// melhores Reels sairam as 13h -> Reels 13:00 de segunda a sexta e 14:30 no fim de
// semana; carrossel do Feed so 2x por semana (quinta e domingo) as 07:00.
// A Luna continua com GOALS/GOAL_TIMES de sempre.
const weekday = (day: string) => new Date(`${day}T12:00:00${OFFSET}`).getUTCDay(); // 0 = domingo
const CLEUZA_FEED_DAYS = [0, 4];
// 23/12: teste de 26/12 a 01/01 com os Reels de volta as 18:00 todos os dias (entrou
// menos gente no bot depois da troca para 13h). Segue 18:00 ate ele decidir.
const CLEUZA_REELS_18H = "2026-12-26";
// 27/12: semana de recuperacao com 3 Reels novos (31/12, 01/01 e 03/01, sempre 18:00):
// estes dias ficam sem Reels para o video novo cair no dia certo. Depois, 1 por dia.
const CLEUZA_NO_REELS = ["2026-12-29", "2026-12-30", "2027-01-02"];
// 31/12: grade nova do administrador a partir de 01/01/2027 (250 creditos por mes):
// Feed todo dia, 5 Stories por dia, Reels dia sim, dia nao (3 ou 4 por semana) e
// horarios diferentes em cada dia da semana. Indice: 0 = domingo.
const CLEUZA_2027 = "2027-01-01";
const CLEUZA_WEEK: Record<"Feed" | "Stories" | "Reels", string[][]> = {
  Feed: [["10:15"], ["19:35"], ["12:10"], ["08:25"], ["19:05"], ["12:35"], ["17:20"]],
  Reels: [["19:10"], ["12:20"], ["18:40"], ["15:10"], ["12:45"], ["18:15"], ["11:30"]],
  Stories: [
    ["09:20", "11:50", "14:35", "17:10", "20:45"],
    ["07:40", "10:25", "14:05", "17:30", "21:10"],
    ["08:15", "10:50", "13:40", "16:25", "20:20"],
    ["07:25", "11:10", "13:20", "17:45", "21:25"],
    ["08:35", "10:40", "14:50", "16:55", "20:55"],
    ["07:50", "11:20", "14:15", "16:35", "21:40"],
    ["09:05", "13:10", "15:25", "18:50", "20:30"],
  ],
};
const reelsDay = (day: string) => Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${CLEUZA_2027}T12:00:00Z`)) / DAY) % 2 === 0;
export function goalsFor(day: string): Record<Goal, number> {
  if (personaId() !== "cleuza") return GOALS;
  if (day >= CLEUZA_2027) return { ...GOALS, Feed: 1, Stories: 5, Reels: reelsDay(day) ? 1 : 0 };
  return { ...GOALS, Feed: CLEUZA_FEED_DAYS.includes(weekday(day)) ? 1 : 0, Reels: CLEUZA_NO_REELS.includes(day) ? 0 : 1 };
}
export function timesFor(goal: Goal, day: string): string[] {
  if (personaId() !== "cleuza") return GOAL_TIMES[goal];
  if (day >= CLEUZA_2027 && goal !== "Canal") return CLEUZA_WEEK[goal][weekday(day)];
  if (goal === "Reels") {
    if (day >= CLEUZA_REELS_18H) return ["18:00"];
    return [[0, 6].includes(weekday(day)) ? "14:30" : "13:00"];
  }
  if (goal === "Feed") return ["07:00"];
  return GOAL_TIMES[goal];
}

// 03/11: so conta como feito o que o administrador aprovou (agendado ou ja
// publicado); o que espera a aprovacao dele ou o robo fica em "waiting" (ocupa o
// horario, mas o dia nao fica completo).
export interface DayCoverage {
  day: string; // AAAA-MM-DD
  counts: Record<Goal, number>; // aprovados
  waiting: Record<Goal, number>; // esperando aprovacao ou o robo
  times: Record<Goal, string[]>; // horarios ja ocupados (HH:MM), aprovados ou esperando
  slots: Record<Goal, { time: string; n: number; ok: boolean }[]>; // cada horario: quantos (Stories por foto) e se ja foi aprovado
  missing: Record<Goal, number>; // sem nada, nem esperando
  goal: Record<Goal, number>; // meta do dia (Cleuza: Feed so em alguns dias)
  complete: boolean;
}

const APPROVED = ["aprovado", "agendado", "publicando", "publicado"];

const dayOf = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: TZ });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
export const todayInBrazil = (at = Date.now()) => new Date(at).toLocaleDateString("sv-SE", { timeZone: TZ });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00${OFFSET}`) + n * DAY).toLocaleDateString("sv-SE", { timeZone: TZ });

// O que ja esta garantido em cada dia: publicacoes do Instagram e do canal +18
// (menos canceladas, falhas e rascunhos) e itens de planos aprovados ainda sem
// publicacao (na fila ou gerando). O +18 so conta quando vai para o canal VIP
// (o que vai so para os pacotes nao aparece no canal). Stories conta por foto (31/10): cada foto da
// publicacao sai como um Stories; o pedido na fila conta as 3 do Criar.
export const STORIES_PER_REQUEST = 3;
export async function coverage(days = 14, start = todayInBrazil()): Promise<DayCoverage[]> {
  // gt com 1 s de folga (= a partir da meia-noite)
  const from = new Date(Date.parse(`${start}T00:00:00${OFFSET}`) - 1000).toISOString();
  const to = new Date(Date.parse(`${addDays(start, days)}T00:00:00${OFFSET}`)).toISOString();
  const [posts, items] = await Promise.all([
    dbSelect<{ id: string; scheduled_at: string; network: string; status: string; flags: { adultDest?: { channel?: boolean } } | null }>(
      "posts",
      `select=id,scheduled_at,network,status,flags&network=in.(instagram,telegram)&status=not.in.(cancelado,falhou,rascunho)&scheduled_at=gt.${from}&scheduled_at=lt.${to}`
    ),
    dbSelect<{ scheduled_at: string; format: string; network: string; plan_id: string; source_item_id: string | null }>(
      "content_plan_items",
      `select=scheduled_at,format,network,plan_id,source_item_id&network=in.(instagram,telegram)&status=in.(na_fila,gerando)&post_id=is.null&scheduled_at=gt.${from}&scheduled_at=lt.${to}`
    ),
  ]);
  // +18 sem adultDest = so o canal (o padrao); com adultDest, so se marcou o canal
  const toChannel = (d: { adultDest?: { channel?: boolean } } | null | undefined) => !d?.adultDest || d.adultDest.channel !== false;
  const adultPlans = [...new Set(items.filter((i) => i.network === "telegram").map((i) => i.plan_id))];
  const planReq = adultPlans.length
    ? new Map((await dbSelect<{ id: string; request: { adultDest?: { channel?: boolean } } | null }>("content_plans", `select=id,request&id=in.(${adultPlans.join(",")})`)).map((p) => [p.id, p.request]))
    : new Map();
  const channelPost = new Set(posts.filter((p) => p.network === "telegram" && toChannel(p.flags)).map((p) => p.id));
  const ids = posts.map((p) => p.id).join(",");
  const [dests, media] = posts.length
    ? await Promise.all([
        dbSelect<{ post_id: string; format: string }>("post_destinations", `select=post_id,format&status=neq.cancelado&post_id=in.(${ids})`),
        dbSelect<{ post_id: string }>("post_media", `select=post_id&post_id=in.(${ids})`),
      ])
    : [[], []];
  const when = new Map(posts.map((p) => [p.id, p.scheduled_at]));
  const approved = new Set(posts.filter((p) => APPROVED.includes(p.status)).map((p) => p.id));
  const photos = new Map<string, number>();
  for (const m of media) photos.set(m.post_id, (photos.get(m.post_id) ?? 0) + 1);
  const entries: { at: string; format: string; n: number; ok: boolean }[] = [
    ...dests
      .filter((d) => d.format !== "Canal" || channelPost.has(d.post_id))
      .map((d) => ({ at: when.get(d.post_id)!, format: d.format, n: d.format === "Stories" ? Math.max(1, photos.get(d.post_id) ?? 1) : 1, ok: approved.has(d.post_id) })),
    // Stories na fila: o robo traz as 3 fotos do Criar (o que reaproveita a foto do Feed leva 1)
    ...items
      .filter((i) => i.network !== "telegram" || (i.format === "Canal" && toChannel(planReq.get(i.plan_id))))
      .map((i) => ({ at: i.scheduled_at, format: i.format, n: i.format === "Stories" && !i.source_item_id ? STORIES_PER_REQUEST : 1, ok: false })),
  ];
  const out: DayCoverage[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const counts = { Feed: 0, Stories: 0, Reels: 0, Canal: 0 } as Record<Goal, number>;
    const waiting = { Feed: 0, Stories: 0, Reels: 0, Canal: 0 } as Record<Goal, number>;
    const times = { Feed: [], Stories: [], Reels: [], Canal: [] } as Record<Goal, string[]>;
    const slots = { Feed: [], Stories: [], Reels: [], Canal: [] } as DayCoverage["slots"];
    for (const e of entries) {
      if (!(e.format in GOALS) || dayOf(e.at) !== day) continue;
      const g = e.format as Goal;
      const time = hhmm(e.at);
      (e.ok ? counts : waiting)[g] += e.n;
      times[g].push(time);
      const same = slots[g].find((s) => s.time === time && s.ok === e.ok);
      if (same) same.n += e.n;
      else slots[g].push({ time, n: e.n, ok: e.ok });
    }
    for (const g of Object.keys(slots) as Goal[]) slots[g].sort((a, b) => a.time.localeCompare(b.time) || Number(b.ok) - Number(a.ok));
    // hoje: horario padrao que ja passou nao da mais para preencher (nao conta como falta)
    const isToday = day === todayInBrazil();
    const nowMs = Date.now();
    const open = (g: Goal) =>
      isToday ? timesFor(g, day).filter((t) => Date.parse(`${day}T${t}:00${OFFSET}`) > nowMs && !times[g].includes(t)).length : Infinity;
    const goal = goalsFor(day);
    const missing = Object.fromEntries(
      (Object.keys(GOALS) as Goal[]).map((g) => [g, Math.min(Math.max(0, goal[g] - counts[g] - waiting[g]), open(g))])
    ) as Record<Goal, number>;
    // completo so com a meta aprovada: o que espera aprovacao ainda pode nao sair
    // (hoje, horario que ja passou sem nada nao conta como falta)
    const complete = (Object.keys(GOALS) as Goal[]).every((g) => counts[g] >= goal[g] || (missing[g] === 0 && waiting[g] === 0));
    out.push({ day, counts, waiting, times, slots, missing, goal, complete });
  }
  return out;
}

// Proximo horario vazio do formato: o primeiro dia (a partir de agora) que
// ainda nao bateu a meta, no primeiro horario padrao livre (e que ainda nao
// passou). taken: horarios ja reservados nesta mesma chamada. Stories: cada
// reserva vale as 3 fotos do Criar.
export async function nextSlot(goal: Goal, taken: string[] = []): Promise<string> {
  const now = Date.now() + 20 * 60_000; // folga para o robo gerar
  for (let page = 0; page < 6; page++) {
    const days = await coverage(30, addDays(todayInBrazil(), page * 30));
    for (const d of days) {
      const reserved = taken.filter((t) => t.startsWith(d.day)).length * (goal === "Stories" ? STORIES_PER_REQUEST : 1);
      if (d.counts[goal] + d.waiting[goal] + reserved >= d.goal[goal]) continue;
      for (const time of timesFor(goal, d.day)) {
        const iso = new Date(`${d.day}T${time}:00${OFFSET}`).toISOString();
        if (Date.parse(iso) < now || d.times[goal].includes(time) || taken.includes(`${d.day} ${time}`)) continue;
        taken.push(`${d.day} ${time}`);
        return iso;
      }
    }
  }
  throw new Error("Não achei horário vazio nos próximos 6 meses.");
}

const WEEKDAY = (day: string) => new Date(`${day}T12:00:00${OFFSET}`).toLocaleDateString("pt-BR", { timeZone: TZ, weekday: "long", day: "2-digit", month: "2-digit" });

export function missingText(d: DayCoverage): string {
  const parts = (Object.keys(GOALS) as Goal[]).filter((g) => d.missing[g] > 0).map((g) => `${d.missing[g]} ${GOAL_LABEL[g]}`);
  const wait = (Object.keys(GOALS) as Goal[]).filter((g) => d.waiting[g] > 0).map((g) => `${d.waiting[g]} ${GOAL_LABEL[g]}`);
  if (!parts.length && !wait.length) return "completo ✅";
  return [parts.length ? `falta ${parts.join(", ")}` : "", wait.length ? `⏳ aprovar ${wait.join(", ")}` : ""].filter(Boolean).join(" · ");
}

// horarios do dia de um formato: ⏳ = ainda nao aprovado; Stories com quantas fotos
const slotText = (d: DayCoverage, g: Goal) =>
  d.slots[g].map((s) => `${s.ok ? "" : "⏳"}${s.time}${g === "Stories" && s.n > 1 ? ` ${s.n} fotos` : ""}`).join(" · ");

// /agenda no bot de aprovacao (01/11): 7 dias com o que ja esta garantido de
// cada formato e os buracos; o proximo buraco de cada formato e onde o pedido
// novo entra sozinho (nextSlot, so leitura: nada e reservado).
export const AGENDA_WEEKS = 4;
const ICON: Record<Goal, string> = { Feed: "📷", Stories: "📱", Reels: "🎬", Canal: "🔥" };
export async function agendaText(week = 0): Promise<string> {
  const days = await coverage(7, addDays(todayInBrazil(), week * 7));
  const lines = [`📅 Agenda — ${WEEKDAY(days[0].day)} a ${WEEKDAY(days[6].day)}`, "✅ = aprovado por você · ⏳ = esperando sua aprovação (ou o robô)"];
  for (const d of days) {
    const onlyWaiting = !d.complete && Object.values(d.missing).every((n) => n === 0);
    lines.push("", `${d.complete ? "✅" : onlyWaiting ? "⏳" : "🕳️"} ${WEEKDAY(d.day)}${d.complete ? " — completo" : onlyWaiting ? " — falta aprovar" : ""}`);
    for (const g of Object.keys(GOALS) as Goal[]) {
      const times = slotText(d, g);
      if (d.goal[g] === 0 && !times) continue; // Cleuza: dia sem carrossel
      lines.push(
        `   ${ICON[g]} ${GOAL_LABEL[g]} ${d.counts[g]}${d.goal[g] || !d.counts[g] ? `/${d.goal[g]}` : ""}${times ? ` (${times})` : ""}${d.waiting[g] > 0 ? ` — ⏳ ${d.waiting[g]} para aprovar` : ""}${d.missing[g] > 0 ? ` — falta ${d.missing[g]}` : ""}`
      );
    }
  }
  const next = async (g: Goal) => {
    try {
      const at = await nextSlot(g, []);
      return `${WEEKDAY(dayOf(at))} às ${hhmm(at)}`;
    } catch {
      return "nenhum nos próximos meses";
    }
  };
  lines.push(
    "",
    "Próximo buraco (o pedido novo entra nele sozinho):",
    `${ICON.Feed} Feed: ${await next("Feed")}`,
    `${ICON.Stories} Stories: ${await next("Stories")}`,
    `${ICON.Reels} Reels: ${await next("Reels")}`,
    `${ICON.Canal} Canal VIP +18: ${await next("Canal")}`,
    "",
    "Para tampar: mande uma foto aqui e escolha Feed, Stories ou 🔥 +18. Reels: dancinha pelo estúdio."
  );
  return lines.join("\n");
}

export function agendaButtons(week: number) {
  const row = [];
  if (week > 0) row.push({ text: "◀ Semana anterior", callback_data: `ag:${week - 1}` });
  row.push({ text: "🔄 Atualizar", callback_data: `ag:${week}` });
  if (week < AGENDA_WEEKS) row.push({ text: "Próxima semana ▶", callback_data: `ag:${week + 1}` });
  return { inline_keyboard: [row] };
}

// Aviso do bot: 9h fala de hoje, 20h de amanha; os dois listam os proximos dias com buraco.
export async function goalsNotice(which: "hoje" | "amanha"): Promise<string> {
  const days = await coverage(8);
  const target = which === "hoje" ? days[0] : days[1];
  const holes = days.slice(which === "hoje" ? 1 : 2).filter((d) => !d.complete).slice(0, 4);
  const lines = [
    `📅 Metas do dia — ${which === "hoje" ? "hoje" : "amanhã"} (${WEEKDAY(target.day)}): ${missingText(target)}`,
    `Aprovados: Feed ${target.counts.Feed}/${target.goal.Feed} · Stories ${target.counts.Stories}/${target.goal.Stories} · Reels ${target.counts.Reels}/${target.goal.Reels} · Canal VIP +18 ${target.counts.Canal}/${target.goal.Canal}`,
  ];
  if (holes.length) lines.push("", "Próximos dias com buraco:", ...holes.map((d) => `• ${WEEKDAY(d.day)}: ${missingText(d)}`));
  else lines.push("", "Os próximos dias estão completos 👏");
  if (target.missing.Reels > 0) lines.push("", "Reels: mande um vídeo ou link de dancinha na Conversa (💃 Fazer dancinha).");
  if (target.missing.Canal > 0) lines.push("", "🔥 Canal VIP +18: mande uma foto aqui no bot e escolha +18 (ou peça no Chat +18 do estúdio).");
  return lines.join("\n");
}
