// Opcoes da dancinha e do video longo usadas no estudio e no bot do Telegram
// (sem dependencia: o navegador tambem importa)

// roupas salvas na galeria da Naiaflow ("Minhas roupas"); o robo procura pelo nome
export const OUTFITS = [
  "Biquíni animal print",
  "Biquíni azul dourado",
  "Biquíni branco",
  "Body rendado vinho",
  "Conjunto casual",
  "Conjunto azul marinho",
  "Conjunto cropped jeans",
  "Conjunto biquíni crochê",
  "Conjunto estampado",
];

// video longo +18: trechos de 5 s (o mesmo de api/_plans.ts LONG_SEGMENT)
const LONG_PIECE = 5;
export const CUT_SECONDS = [5, 10, 15]; // so um pedaco do video longo (02/11)
export const longPieces = (duration: number) => Math.max(1, Math.ceil(duration / LONG_PIECE - 0.02));
// pedaco do video longo: do segundo "from", "seconds" arredondado para cima em
// trechos de 5 s; o comeco recua se passar do fim; o video todo = completo (undefined)
export function longCut(duration: number, from: number, seconds: number): { from: number; seconds: number } | undefined {
  const size = Math.max(1, Math.ceil(seconds / LONG_PIECE)) * LONG_PIECE;
  if (size / LONG_PIECE >= longPieces(duration)) return undefined;
  return { from: Math.min(Math.max(0, Math.round(from)), Math.max(0, Math.floor(duration - size))), seconds: size };
}

// dancinha sem legenda (02/11: Reels saiam so com as hashtags): uma frase do
// dia da semana da publicacao (horario de Brasilia) + uma chamada que varia
const DANCE_DAY = [
  "Domingou com dancinha ☀️",
  "Segunda com a energia lá em cima 💃",
  "Terça pedindo uma trend ✨",
  "Quarta é dia de dançar no meio da semana 💃",
  "Quintou e eu já tô no clima ✨",
  "Sextou pedindo dancinha 💃",
  "Sabadou com a trend do momento ✨",
];
// 05/12: 3.111 visitas ao perfil e so 31 cliques no link num dia; a chamada passa a
// ser "comenta QUERO" (a resposta automatica do Business Suite manda o link na DM)
// 05/12 (2): 93% dos seguidores sao de fora (Ira, Egito, India, EUA...): a chamada vai
// tambem em ingles, com a mesma palavra QUERO (e a que a resposta automatica reconhece)
const DANCE_CALL = [
  "Comenta QUERO que eu te mando meu cantinho secreto 🔥 🌎 Comment QUERO and I'll DM you my secret page 🔥",
  "Comenta QUERO que eu te chamo no direct 😏 🌎 Comment QUERO and I'll slide into your DMs 😏",
  "Quer ver o que não posso postar aqui? Comenta QUERO 🤫 🌎 Want to see what I can't post here? Comment QUERO 🤫",
  "Comenta QUERO e eu te mando o resto 😈 🌎 Comment QUERO and I'll send you the rest 😈",
];
// 08/12 (analise da Meta AI do @joobcoroa): os Reels com "Comenta QUERO" foram os
// piores da semana (05-07/12) e os com "Nota de 0 a 10?" passaram de 100 mil views.
// Cleuza: pergunta simples em PT + EN; chamada para o link da bio so 3x por semana
// (terca, quinta e sabado). Teste de 09 a 15/12; a Luna segue com DANCE_CALL.
// 08/12 (2): Meta AI viu que pergunta de CONVITE ("Quem danca comigo?", "Acertei o
// passo?") trouxe mais seguidores que a nota (4/12 e 30/11); a nota da mais views.
const CLEUZA_ASK = [
  "Quem dança comigo, meu amor? 💃 🌎 Who's dancing with me, baby? 💃",
  "Acertei o passo? Fala a verdade 😏 🌎 Did I nail the move? Be honest 😏",
  "Nota de 0 a 10, meu amor? 😏 🌎 Rate me 0 to 10, baby? 😏",
  "Dança comigo ou fica só olhando? 👀 🌎 Dance with me or just watching? 👀",
  // 27/12: mais perguntas (a nota de 0 a 10 saiu em 4 de 7 Reels e cansou)
  "Café ou cerveja comigo? ☕🍺 🌎 Coffee or beer with me? ☕🍺",
  "De onde você tá me vendo, meu amor? 🌎 Where are you watching me from, baby?",
  "Praia ou piscina, meu amor? 🌊 🌎 Beach or pool, baby? 🌊",
];
// 27/12: legendas das datas da semana de recuperacao (plano do Muse ajustado)
const CLEUZA_DATES: Record<string, string> = {
  "2026-12-31": "Pronta pra virada, meu amor ✨ Que nota você dá pra esse branco? 🌎 Ready for New Year's Eve, baby ✨ How do you rate this white look?\nMeu cantinho tá no link da bio 👑 🌎 Link in bio 👑\n#maturewoman #over40",
  "2027-01-01": "Feliz 2027, meu amor 🎆 Qual seu desejo pra esse ano? 🌎 Happy 2027, baby 🎆 What's your wish for this year?\n#maturewoman #over40",
  "2027-01-03": "Praia ou piscina, meu amor? 🌊 Responde aí que eu quero saber 🌎 Beach or pool, baby? 🌊 Tell me\nManda pra quem ia comigo 😂 🌎 Send it to who's coming with me 😂\n#maturewoman #over40",
};
const CLEUZA_BIO = [
  "O resto tá no link da bio 👆 🌎 The rest is in my bio link 👆",
  "Meu cantinho secreto tá na bio, meu amor 🤫 🌎 My secret spot is in my bio 🤫",
  "Quer ver o que não cabe aqui? Link na bio 🔒 🌎 Want to see more? Link in bio 🔒",
];
export function danceCaption(at: string | number | Date, seed = "", persona = "luna"): string {
  const when = new Date(at);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(when);
  const index = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(day);
  const pick = [...seed].reduce((sum, c) => sum + c.charCodeAt(0), Math.floor(when.getTime() / 86_400_000));
  if (persona === "cleuza") {
    const dated = CLEUZA_DATES[when.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" })];
    if (dated) return dated;
    // so o dia decide a pergunta: nunca repete antes de passar por todas
    const ask = CLEUZA_ASK[Math.floor((when.getTime() - 3 * 3600_000) / 86_400_000) % CLEUZA_ASK.length];
    return [2, 4, 6].includes(index) ? `${ask}\n${CLEUZA_BIO[pick % CLEUZA_BIO.length]}` : ask;
  }
  return `${DANCE_DAY[Math.max(0, index)]} ${DANCE_CALL[pick % DANCE_CALL.length]}`;
}

// link que da para usar no Copiar movimento (video de rede social)
export const DANCE_LINK = /https:\/\/(?:www\.|vm\.|vt\.|m\.)?(?:tiktok\.com|instagram\.com\/(?:reel|reels|p)\/|youtube\.com\/shorts\/|youtu\.be\/|x\.com\/|twitter\.com\/)\S*/i;
