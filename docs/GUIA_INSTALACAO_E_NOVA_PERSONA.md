# Guia completo: instalar o estúdio do zero e criar uma persona nova

Escrito em 14/12/2026 para quem vai montar uma cópia própria do sistema
(Luna Vox Studio) em outro PC, com as **suas próprias contas**, e criar uma
persona nova. Se você usa o Claude (Claude Code), abra a pasta do projeto nele
e diga: **"Leia docs/GUIA_INSTALACAO_E_NOVA_PERSONA.md e me ajude a seguir o
passo N"**. O Claude conhece o resto do código a partir daqui.

---

## 0. Regras que não mudam

- A persona é **personagem fictícia criada com IA e adulta**. Nada de rosto,
  corpo ou nome de pessoa real, nem foto de pessoa real como base do clone.
- Conteúdo **+18 só no canal VIP pago do Telegram** (e Fanvue/Privacy, se
  ligar), nunca no Instagram ou TikTok. Nunca com aparência de menor de idade,
  nunca de pessoa real identificável. As regras das IAs do estúdio já seguem
  isso; não remova.
- Pagamento por Pix (PushinPay) exige conta de banco do comprador: na prática,
  só maior de idade.
- **Chaves e senhas nunca vão para o GitHub nem para o chat.** Ficam nas
  variáveis da Vercel, no Supabase ou em arquivos fora do git (`.env`,
  `.secrets/`, `worker/luna-worker.env`).
- Mídia (fotos e vídeos) também não vai para o git: a pasta `conteudos/` é
  ignorada. **Faça backup dela** (OneDrive, Google Drive ou HD externo). O
  dono original perdeu o PC num SSD queimado.

---

## 1. Como o sistema funciona (visão geral)

```
 Celular (Telegram)            Navegador
   │  aprova / pede foto          │  estúdio (painel)
   ▼                              ▼
 Vercel  ── frontend/ (React) + frontend/api/*.ts (funções serverless)
   │        login, planos, chat com IA, aprovações, vendas, Pix, Instagram
   │
   ├── Supabase  (banco Postgres + arquivos + tabela kv de configurações)
   ├── OpenRouter (IAs de texto e de visão: legendas, prompts, leitura de foto)
   ├── Telegram   (bot de aprovação do admin, bot de vendas, canal VIP +18)
   ├── PushinPay  (Pix dos pacotes)
   └── Meta / TikTok (publicação, opcional)

 PC do administrador ── worker/luna_worker.py (o "robô")
   abre a Naiaflow no Chrome, gera as fotos/vídeos com o clone da persona
   e devolve para o estúdio → chega no Telegram para aprovar
```

- **Naiaflow** (app.naiaflow.com) é onde as imagens são geradas, com um
  **clone** da persona. É paga por créditos.
- O **robô do PC** é quem clica na Naiaflow. Sem o PC ligado com o robô, o
  estúdio planeja e vende, mas não gera foto nova.
- Várias personas no mesmo estúdio: cada pedido leva a persona (`X-Persona`
  ou `?p=`), e o servidor separa os dados (coluna `persona` no banco,
  prefixo `<persona>:` nas configurações). Veja `frontend/api/_persona.ts`.
- `backend/`, `workflows/`, `comfyui_nodes/` e os scripts de RunPod são da
  fase antiga (geração própria em GPU alugada). **Não são necessários** para
  o fluxo atual com Naiaflow.

---

## 2. Contas que você precisa criar (todas suas)

| Serviço | Para quê | Obrigatório? |
|---|---|---|
| GitHub | guardar o código (faça um *fork* ou cópia do repositório) | sim |
| Vercel (plano Hobby serve) | hospedar o estúdio e as funções | sim |
| Supabase (plano grátis serve) | banco, arquivos e configurações | sim |
| OpenRouter | IAs de texto/visão (com crédito) | sim |
| Telegram | bots e canal VIP | sim |
| Naiaflow | gerar imagens/vídeos com o clone | sim |
| PushinPay | receber Pix | para vender |
| Meta for Developers (app) | Instagram automático, comentários, DM | opcional |
| TikTok for Developers | rascunho no TikTok | opcional |
| Fanvue / Privacy | venda por cartão / para brasileiros | opcional |

---

## 3. Preparar o PC (Windows)

Instale:
1. **Git** — git-scm.com
2. **Node.js 20 LTS** — nodejs.org
3. **Python 3.11** — python.org (marque "Add Python to PATH")
4. **Google Chrome**
5. **Claude Code** (app do Claude ou `npm install -g @anthropic-ai/claude-code`)

Baixe o projeto (de preferência numa pasta **fora** da Área de Trabalho do
OneDrive, ex.: `C:\estudio`), ou use o seu fork:

```
git clone https://github.com/<seu-usuario>/<seu-fork>.git estudio
cd estudio
```

---

## 4. Supabase (banco)

1. Crie um projeto em supabase.com. Anote:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **Secret key** (`sb_secret_...`, em Project Settings → API Keys).
     Nunca use essa chave no navegador.
2. Em **SQL Editor**, rode **um por vez, nesta ordem**, cada arquivo de
   `supabase/migrations/`:
   `0001_fundacao.sql` → `0002` → … → `0011_kv.sql`.
   Todos podem rodar de novo sem estragar nada.
3. (Recomendado) Lembretes a cada minuto: ative as extensões **pg_cron** e
   **pg_net** (Database → Extensions) e siga as instruções do topo de
   `supabase/cron/processar_fila.sql` (precisa do `JOBS_SECRET` do passo 5).

---

## 5. Vercel (o estúdio no ar)

1. Em vercel.com → **Add New → Project** → importe o seu repositório.
2. **Root Directory: `frontend`** (o `vercel.json` está lá). Framework: Vite.
3. Em **Settings → Environment Variables**, cadastre:

| Variável | O que é | Obrigatória |
|---|---|---|
| `APP_LOGIN_EMAIL` | seu e-mail de login no estúdio | sim |
| `APP_LOGIN_PASSWORD` | senha inicial de login (troca depois em Meu perfil) | sim |
| `SESSION_SECRET` | texto aleatório longo (40+ caracteres) | sim |
| `TOKEN_ENCRYPTION_KEY` | texto aleatório longo; cifra os tokens guardados. **Não troque depois** | sim |
| `SUPABASE_URL` | Project URL do Supabase | sim |
| `SUPABASE_SECRET_KEY` | secret key do Supabase | sim |
| `OPENROUTER_API_KEY` | chave do OpenRouter (`sk-or-...`) | sim |
| `PUBLIC_APP_URL` | endereço do seu site, ex.: `https://meu-estudio.vercel.app` | sim |
| `JOBS_SECRET` | aleatório, 32+ caracteres (fila/cron) | sim |
| `OPENROUTER_MODEL`, `OPENROUTER_MODEL_VISION`, `OPENROUTER_MODEL_ADULT`, `OPENROUTER_MODEL_LESSONS` | trocar os modelos padrão | não |
| `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID`, `INSTAGRAM_REDIRECT_URI` | Instagram pelo Facebook | não |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI` | TikTok | não |

   Para gerar texto aleatório: no PowerShell,
   `[Convert]::ToBase64String((1..36 | % { Get-Random -Max 256 }))`.
   As variáveis `RUNPOD_*`, `LUNA_BACKEND_URL` e `LUNA_MAX_GPU_PRICE` são da
   fase antiga e podem ficar vazias.
4. **Deploy**. A cada `git push` na `main`, a Vercel publica sozinha.
5. Abra o site, entre com o e-mail e a senha. Troque a senha em **Meu perfil**.

---

## 6. Telegram

### 6.1 Bot de aprovação (seu, do administrador)
1. No Telegram, fale com **@BotFather** → `/newbot` → guarde o token.
2. No estúdio: **Meu perfil → Telegram** → cole o token → abra o bot no
   Telegram e toque em **Começar** → no estúdio, **Conectar**.
3. Daí em diante as fotos geradas chegam nesse bot com ✅ Aprovar / ✏️ Pedir
   correção. Mandar uma foto **como foto** nesse bot abre um pedido: ele lê a
   imagem e pergunta Feed, Stories ou +18.

### 6.2 Canal VIP +18
Crie um **canal privado**, coloque o bot de aprovação como **administrador**
e, no estúdio, use o botão do canal (Meu perfil → Telegram). As publicações
+18 aprovadas vão para lá.

### 6.3 Bot de vendas (para os fãs)
Crie **outro** bot no @BotFather (nunca o mesmo da aprovação) e cole o token
em **Vendas**. Lá ficam os pacotes, os preços, a promoção e os fãs.

Pacotes usados hoje (ajuste à vontade em Vendas):
- **Ensaio** R$ 9,90 · **Álbum VIP sem censura** R$ 19,90 ·
  **VIP** R$ 29,90 (vídeo + fotos, conteúdo novo quase todo dia; avulso ou mensal)
- Todo pacote **expira em 30 dias**.

### 6.4 Pix (PushinPay)
No painel da PushinPay gere o **token da API** e cole em **Vendas → Pix
(PushinPay)**. Use o ambiente de **produção**.

---

## 7. Naiaflow e o clone da persona

1. Crie a conta em app.naiaflow.com e compre créditos.
2. Crie o **clone** da persona nova (rosto e corpo **gerados por IA**, nunca
   fotos de pessoa real). Anote o **nome exato do clone**: ele entra no código
   (passo 9, campo `clone`).
3. Faça alguns testes à mão para conhecer a tela. A Naiaflow muda a tela de
   vez em quando; quando o robô parar, é ajustar o `worker/luna_worker.py`
   (peça ao Claude, mandando a foto da pasta `conteudos/_erros`).

---

## 8. O robô do PC (worker)

```
cd worker
python -m pip install -r requirements.txt
python -m playwright install chromium
```

1. No estúdio: **Configurações → Automação do PC → Conectar este
   computador**. Baixa o `luna-worker.env`; coloque dentro de `worker/`.
   É a chave do PC: não compartilhe; para trocar, gere outra.
2. **Só na primeira vez**: dois cliques em `Entrar na Naiaflow.bat`, entre com
   a conta (Google) no Chrome que abrir e feche quando aparecer a tela de
   geração.
3. Dois cliques em `Iniciar automação.bat` e deixe a janela aberta.
   Para abrir com o Windows: atalho dele em `shell:startup`.
4. Registro: `worker/luna-worker.log`. Fotos das telas com erro:
   `conteudos/_erros/`. É isso que o Claude precisa ver para corrigir.

Detalhes em `worker/README.md`.

---

## 9. Criar a persona nova

Use a **Cleuza** como modelo: é o exemplo de segunda persona. Troque
`<id>` por um id curto em minúsculas (ex.: `bia`).

1. **Servidor** — `frontend/api/_persona.ts`, objeto `PERSONAS`: copie o
   bloco `cleuza` e preencha `id`, `name`, `fullName`, `handle` (Instagram,
   ou `null`), `clone` (nome exato na Naiaflow), `hair`, `style` (guia de
   estilo dos posts) e `brief` (ficha da personagem: idade adulta, jeito,
   bordões, público, cenários).
2. **Estúdio** — `frontend/src/studio/persona.ts`, lista `PERSONAS`:
   acrescente `{ id, name, short, subtitle, avatar }`.
3. **Prompts** — `frontend/api/_photo_blocks.ts`: acrescente o nome em
   `PERSONA_START` e `PLACEHOLDER` (ex.: `/^(luna|cleuza|bia)\b/i`).
4. **Banco** — no SQL Editor:
   `insert into public.characters (name, description) values ('<Nome>', '<descrição curta>');`
5. **Robô** — `worker/luna_worker.py`: as personas chegam sozinhas do
   estúdio. Se o corpo do clone precisar vir sempre do clone na dancinha,
   acrescente o id em `BODY_FROM_CLONE`.
6. Opcional, por persona: respostas de comentários/DM no jeito dela
   (`_ig_comments.ts`, `_ig_dm.ts`), chamadas da legenda (`_outfits.ts`),
   metas do dia (`_metas.ts`). Procure por `cleuza` nesses arquivos.
7. `git push` → a Vercel publica. No estúdio, troque para a persona nova
   no seletor do topo e conecte **para ela**: o bot de aprovação
   (o webhook fica em `/api/telegram/webhook/<id>`), o bot de vendas, o canal
   VIP e o Instagram. O Pix é o mesmo para todas as personas.

Se a sua cópia for **só** da persona nova, você pode deixar a Luna como está
e nunca usar, ou pedir ao Claude para trocar a persona padrão
(`DEFAULT_PERSONA` em `_persona.ts` e `DEFAULT` em `studio/persona.ts`).

---

## 10. Rotina do dia a dia

1. **Assistente → Planejamento**: a IA monta a grade (Feed, Stories, Reels,
   Canal VIP) e você aprova.
2. O robô gera na Naiaflow → chega no Telegram → ✅ aprovar ou ✏️ corrigir.
3. Aprovado vai para o destino (Instagram, canal VIP, pacotes).
4. Todo dia às 09:00 o bot manda o que falta da semana.
5. Para recriar uma referência: mande a foto no bot de aprovação (como foto),
   escolha o destino, confira o resumo e toque em **Gerar**.
6. Reels de dancinha: mande o vídeo ou link na Conversa (💃 Fazer dancinha).

---

## 11. Problemas comuns

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| Foto chega no bot e nada acontece | foi mandada como arquivo, ou veio de outro bot sem avisar o estúdio | mande como foto, ou encaminhe a foto para o próprio bot |
| Robô para no "Gerar" | a Naiaflow mudou a tela, ou acabaram os créditos | ver `luna-worker.log` e `conteudos/_erros/`; pedir ajuste ao Claude |
| "Sessão expirada" no robô | login da Naiaflow venceu | rodar `Entrar na Naiaflow.bat` de novo |
| Pix "quase pronto" | token da PushinPay não colado | Vendas → Pix |
| Estúdio dá erro de banco | migração faltando | rodar as migrações 0001–0011 na ordem |
| Login não entra | variáveis de login faltando na Vercel | conferir passo 5 e fazer novo deploy |

---

## 12. Backup (não repita o SSD queimado)

- **Código**: sempre `git push` (o Claude faz commit e push quando você
  pede).
- **Mídia** (`conteudos/`, `luna-vox.json`): pasta sincronizada no
  OneDrive/Google Drive ou cópia semanal num HD externo.
- **Arquivos de chave** (`worker/luna-worker.env`, `.secrets/`): dá para
  gerar de novo pelo estúdio; não precisa backup, mas também não suba no git.
- Banco, arquivos e configurações ficam no Supabase/Vercel, fora do PC.
