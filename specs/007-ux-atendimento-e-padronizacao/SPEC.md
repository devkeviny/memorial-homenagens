# SPECIFICATION: 007 — UX DO ATENDIMENTO E PADRONIZAÇÃO DO SITE (LEIGOS)

> Criada: 29/12/2026, por Sage, a partir dos diagnósticos do coder
> (proc_4f543a44c27b e proc_42667e14bdac, main `a2d2e6d`) e dos relatos
> diretos do Kevinny. Autoridade vinculante para a execução desta etapa.
> Execução por ciclos coder → reviewer; verificação real antes de fechar.

## Objetivo

Tornar o atendimento e o site do Memorial **naturais para pessoas leigas**
(metáfora WhatsApp, zero jargão), com carregamento instantâneo, visual
padronizado e histórico durável por usuário.

## User stories

1. Como visitante leigo, ao abrir o chat eu vejo **na hora** (sem esperar
   LLM) uma mensagem de boas-vindas com botões que eu entendo.
2. Como visitante leigo, os botões usam **linguagem minha** ("Criar a
   vinheta", "Quero uma imagem para postar"), não jargão interno.
3. Como visitante, o chat tem **animações suaves** (balões que aparecem,
   botões, indicador "o agente está escrevendo…"), estilo WhatsApp.
4. Como visitante, a tela nunca mostra elementos sobrepostos (chip de foto
   sobre a barra de digitação) nem bolhas grudadas.
5. Como visitante que voltou à aba, nunca vejo "Retomamos sua conversa"
   se a sessão do servidor já expirou.
6. Como visitante, todas as páginas do site seguem **o mesmo padrão
   visual** (o padrão "Criar Postagens"/card bento da Home).
7. Como usuário, minhas vinhetas ficam **no meu histórico, por usuário**
   (Supabase), não por sessão anônima que expira.

## Requisitos funcionais

### RF1 — Greeting pronta do servidor (sem LLM)
- O servidor responde à abertura com texto + botões **pré-definidos**
  (renderizados no 1º paint, alvo < 500 ms).
- `CHAT_GREETING`/`CHAT_CHOICES` (`chatGreeting.ts:13,18`) viram a
  **fonte primária**; o LLM só assume DEPOIS do primeiro input do usuário.
- Rótulos leigos obrigatórios (trava no servidor): "Criar a vinheta",
  "Escolher uma música do acervo", "Tenho o nome de uma música",
  "Quero uma imagem para postar". Proibido "Começar a homenagem".
- Quando o LLM assumir o turno, botões que ele mandar passam pela mesma
  trava de rótulo (lista permitida ou filtro de jargão).

### RF2 — Correções visuais do chat
- Chip "Foto anexada" (`ChatScreen.tsx:1250-1254`): nunca sobrepor a
  barra de digitação (composer fixo) — reservar espaço ou mover para
  dentro da área de mensagens.
- VoiceNote com espaçamento próprio (`ChatScreen.tsx:990`): gap entre
  balão de texto e nota de voz (não colar como continuação).
- Indicador "processando…" visível também durante o carregamento inicial
  e demais chamadas fora de `run()` (`ChatScreen.tsx:1102,333`).

### RF3 — Sessão/transcrição
- `sessionStorage` da transcrição (`TRANSCRIPT_KEY`, ChatScreen.tsx:114)
  é **invalidado** quando a sessão do servidor expira
  (`invalid_session`, memorialApi.ts:300-315): sem "Retomamos sua
  conversa" falso em sessão nova.

### RF4 — Padronização de páginas
- Um único componente de navegação "Voltar ao início" (substituir os 3
  estilos: HistoricoScreen:254, SobreScreen:20, PrivacidadeScreen:19,
  ArtesSubmenuScreen:15, ChatScreen:964).
- Padrão de espaçamento/margem = card bento da Home (`HomeScreen.tsx:68-120`:
  `p-6 sm:p-8 lg:p-10 rounded-[28px]`, `min-h-11` nos botões) aplicado a
  Histórico, Sobre, Privacidade e demais páginas.
- Remover "Limpar cópia local" e o texto de cópia local do Histórico
  (4 pontos: HistoricoScreen:26,273,288,425) — com RF5, o cache local
  deixa de ser prometido ao usuário.
- Badges do H1 ("N gerações" / "Minhas homenagens"): quebra controlada
  com `min-w-0`/`truncate` no título, alinhamento estável < 360px
  (HistoricoScreen:260-268).

### RF5 — Histórico por usuário (Supabase)
- Ligação job → `user_id` no Supabase (visão por usuário, não por sessão
  anônima): login leve (o Kevinny definirá o mecanismo com o coder —
  sugerir opções na abertura do ciclo, ex.: link mágico por WhatsApp).
- Histórico lista as vinhetas do usuário com ouvir/baixar, sobrevivendo
  à expiração de sessão; retention de 7 dias permanece como padrão do
  plano atual (revisável depois).

### RF6 — Animações (estilo WhatsApp, para leigos)
- Balões de mensagem com animação de entrada suave; botões de resposta
  rápida com micro-animação; indicador "o agente está escrevendo…" nos
  três pontinhos já existentes, estendido a todos os estados de espera.
- Referência de padrões: reactbits (https://reactbits.dev/,
  https://pro.reactbits.dev/docs/app-ui/chat) ou biblioteca equivalente
  já presente no projeto (framer-motion). Respeitar
  `prefers-reduced-motion` (já tratado no indicador atual).

## Restrições e invariantes

- R1: Nada no servidor deixa de validar entrada por causa da trava de
  rótulos (turno nunca quebra se o LLM mandar choices fora da lista —
  cai no default fixo).
- R2: Suíte e tipagem continuam verdes (137/137 + 261/261 baseline; tsc 0).
- R3: Dark/light mode preservado em tudo (usar tokens existentes).
- R4: Acessibilidade mantida (aria-live no indicador, foco no composer).
- R5: Deploy: Coolify rebuild via API + Vercel manual (regra Kevinny).
- R6: Latência medida em todo E2E (regra permanente do Kevinny):
  tabela por turno + p50/p99, incluindo o tempo da abertura (alvo < 500 ms).

## Edge cases

- LLM fora do ar na abertura → greeting pronta cobre (zero dependência).
- Sessão expira com aba aberta → transcript invalidado, greeting nova.
- Usuário sem login vendo Histórico → empty state com CTA de criar/entrar.
- Celular < 360px → badges quebram linha de forma controlada.
- `prefers-reduced-motion` → sem animações, só transições mínimas.

## Plano de execução (ciclos coder → reviewer)

- **C1:** RF1 + RF3 (servidor: greeting pronta, trava de rótulos,
  invalidação de transcript) — a maior dor do usuário primeiro.
- **C2:** RF2 + RF4 (correções visuais do chat e padronização de páginas,
  remoção da cópia local).
- **C3:** RF5 (Supabase user_id + histórico por usuário; login leve).
- **C4:** RF6 (animações reactbits/framer-motion em todo o chat).
- Cada ciclo: testes reais + screenshots mobile 390×844 + revisão
  adversarial antes do deploy; deploy consolidado por ciclo aprovado.
