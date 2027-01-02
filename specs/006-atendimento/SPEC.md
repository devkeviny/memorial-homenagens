# Spec: 006 — Atendimento do Memorial (fluxo, segurança, gaps)

Repositório: memorial-homenagens. Módulo-id: `006-atendimento`.
Documento-mãe desta fase (a capability map está em `CAPABILITY-MAP.md`).

## Objective

Garantir que o atendimento conversacional do Memorial funciona de ponta a ponta
para um visitante leigo (e em luto), está blindado no que toca a segurança e
dados pessoais, e que os gaps conhecidos têm caminho de fechamento documentado.

Usuário: visitante do site memorial-homenagens.vercel.app, em geral quem organiza
ou avisa uma cerimônia, de celular, com pouco tempo e muita sensibilidade.
Sucesso: ele consegue gerar a vinheta com dados corretos, sem expor dados
pessoais a terceiros e sem ficar preso num erro sem saída.

## Tech Stack

- Servidor: Node 22 + TypeScript ESM, `node:http` (sem framework), better-sqlite3.
- Frontend: React 19 + Vite + Tailwind.
- Agente: gateway Hermes (ProfileAtendimentoAdapter) + ferramentas MCP internas.
- Áudio: audio-service (Coolify) via AudioServiceJobAdapter; voz do chat via
  Phonon sidecar ou audio-service.
- Testes: `node --test` (servidor em `server/test/*.ts`, cliente em `src/**/*.test.mjs`).

## Commands

```
Build:            npm run build            (tsc + vite build)
Build servidor:   npm run build:server
Testes servidor:  npm run test:server      (build:server + node --test)
Testes cliente:   npm run test:client
Dev:              npm run dev
```

## Project Structure

```
server/src/routes/       HTTP do memorial-api (chat, artifacts)
server/src/services/     atendimentoService, guards, vinhetaService, chatVoiceService
server/src/store/        sqliteStore (sessões, conversas, jobs, áudio)
server/src/http/         safeLog (log sem conteúdo de conversa)
src/screens/ChatScreen.tsx   tela do chat (reenvio, retomada, áudio)
src/lib/memorialApi.ts       cliente HTTP + sessão em sessionStorage
specs/006-atendimento/       ESTA spec
```

## Code Style

TypeScript ESM com `.js` no import relativo, comentários em pt-BR citando o
parecer/cartão que motivou a mudança, um motivo por mudança, zero `any`
implícito. Exemplo real do padrão:

```ts
// Guarda de progresso (parecer do PR #17, ajuste 1): campo já preenchido
// só muda se houve correção pedida pelo visitante.
const guard = applyStateWithGuard(previous, stateWithoutMusic, [...]);
```

## Testing Strategy

- Servidor: `node --test` com stores em memória e adapters fake; contrato HTTP
  real (chatRoute, jobsArtifacts) sempre no socket, não direto no serviço.
- Cliente: `node --test` em `.test.mjs` espelhando cada lib de `src/lib`.
- Todo PR leva o teste de prova do que corrige — quando o bug é de produção,
  prova diferencial (base viola, head passa).
- E2E/smoke em produção é anexado ao cartão (RELATO-E2E + MP3), não fica só em CI.

## Boundaries

- **Always:** validar entrada no servidor (nada confia no cliente); logs só com
  metadados; prova de posse de sessão em toda rota que lê dado de visitante;
  testes verdes antes do commit; prova real anexada ao PR/cartão.
- **Ask first (Kevinny, via cartão):** mudar o escopo desta spec; alterar o
  contrato do envelope do agente; mudar o TTL de 7 dias.
- **Never:** segredo em log/payload; logar conteúdo de conversa ou dado do
  falecido; remover teste que falha sem aprovação; expor rota sem checar posse.

## Success Criteria (testáveis)

Ver os módulos: cada critério é verificado por teste ou auditoria com prova.

### 006.1 chat-flow (fluxo do atendimento)

1. Tipos de peça (`tipo_peca`: nota de falecimento / aviso de horário / aviso
   de sepultamento) fluem do envelope do agente para o texto narrado, e o card
   segue ÚNICO. Teste prova: envelope com `tipo_peca` + `correct` alterando
   `tipo_peca` não derruba o turno nem mantém valor velho silencioso.
2. Reinício de pedido na mesma sessão: visitante disse "quero fazer outra
   homenagem" — o atendimento deve oferecer recomeço preservando a sessão
   (novo ciclo collect → confirm → generate). Teste prova: segunda vinheta
   gerada por PATCH dos dados + nova confirmação, sem tocar no job anterior.
3. Recusa de dados obrigatórios: campo base ausente nunca fecha card (regra
   `baseFields.every(...)`). Teste prova: estado com `mensagem` vazia não gera
   `confirmation_card`.
4. Erro com reenvio: bolha do visitante marcada `failed` e botão de retry
   reenvia a MESMA mensagem. **Já merged (PR #16).** Prova de regressão: teste
   cliente que reenvia o texto idêntico após falha de rede.

### 006.2 chat-security (segurança do atendimento)

1. **Rate limit no chat** (`POST /api/memorial/chat`): hoje NÃO existe limite
   por sessão/IP para o texto — cada chamada gera TTS (`chatVoice.enqueue`) e
   chamada ao gateway. Critério: janela por sessão (ex.: 20 mensagens/min e
   teto de turns por hora) devolvendo 429 com `retry-after`, sem destruir
   sessão; teste prova: 30 requisições rápidas → 429 a partir do teto.
2. **Rate limit na criação de sessão** (`POST /api/memorial/sessions`): é
   anônima e cria linha no SQLite a cada chamada. Critério: limite por IP
   (janela/contagem) com 429; teste prova em HTTP real.
3. **Headers de segurança**: a API hoje não manda CSP/X-Frame-Options/
   Referrer-Policy/HSTS. Como é API consumida pelo site (origem própria,
   `sessionStorage`), critério mínimo: `X-Content-Type-Options: nosniff` em
   TODA resposta JSON (hoje só nos artefatos), `X-Frame-Options: DENY`,
   CORS restrito ao domínio do site (sem `*`).
4. **Exposição de dados do falecido**: `plainSession` devolve os dados apenas
   ao dono do token (`requireOwnedSession`) — OK. Gaps a auditar com prova:
   `GET /api/memorial/chat/audio/:key` verifica dono (OK) mas `chatVoice` serve
   áudio gerado sem conferir conteúdo (o `reply` vai ao TTS de qualquer forma —
   aceitável, é fala do agente); o log (`safeLog`) não deve conter `reply`,
   `message` nem nomes — teste prova: snapshot do log em turno real não
   contém substring do texto do visitante.
5. **Validação de entrada**: tamanho do corpo (16 KB) e JSON já validados;
   faltam limites de tamanho por campo do `state` (ex.: `mensagem` com 10 KB
   de texto entra no TTS e no prompt). Critério: cada campo string do state
   com máximo (ex.: nome ≤ 200, mensagem ≤ 2000, cidade ≤ 120) rejeitado no
   servidor com `invalid_data`; teste prova.
6. **Sem segredo em log/payload**: auditoria com teste que força erro de
   gateway e verifica que a mensagem de erro HTTP não contém apiKey/baseUrl.

### 006.3 session-auth (emissão e autenticação — auditoria de prova)

1. Token de sessão: `mem_tok_` 24 bytes aleatórios, guardado SÓ como hash
   SHA-256; comparação constante (`safeEqual`). Auditoria: teste que token
   errado em qualquer rota protegida dá 401 e que o banco nunca tem texto
   claro do token.
2. Posse: `requireOwnedSession` em PATCH/data, confirm, GET session, chat,
   música, jobs e artefatos — auditoria com teste por rota (token de outra
   sessão → 403), incluindo `jobsArtifacts` (a rota separada `getJob(id, token)`).
3. Recibo de confirmação (`rcpt_`) só é aceito na sessão dona; expira
   (confirmation_expires_at). Teste existente cobre; prova de auditoria:
   recibo de sessão A não gera vinheta na sessão B (403).
4. Ferramentas internas `/internal/tools/*`: chave escopada com
   `timingSafeEqual`; `gerar_vinheta` exige recibo da sessão. Auditoria:
   chamada sem chave → 401; com chave e recibo de outra sessão → 403.

### 006.4 voice-upload (áudio do visitante — gap do Whisper Groq)

Objetivo: visitante fala e o texto entra no atendimento (o chat hoje só aceita
texto digitado; o microfone do navegador foi escondido no PR #16 porque o
ditado nativo não atende pt-BR confiável).

1. Endpoint de upload no memorial-api: `POST /api/memorial/chat/audio`
   (multipart ou binário com header) autenticado pela SESSÃO, com teto por
   tamanho (ex. 2 MB) e duração implícita, devolvendo transcrição que o
   cliente trata como `message`.
2. Rate limit: por sessão (ex.: 10 áudios/hora) + tamanho — 429 com
   `retry-after`.
3. Transcrição: Whisper Groq via OmniRoute (credencial própria, NUNCA no
   cliente, nunca em log). Segredo só em env do servidor.
4. Validação: só mime de áudio aceito; o texto transcrito passa pela MESMA
   validação do `message` (limite de tamanho) antes de entrar no atendimento.
5. Prova: teste HTTP real com fixture de áudio curto (fake do provedor) —
   upload → 200 com transcrição; sem token → 401; > 2 MB → 413; > teto → 429.
   Frontend: botão de microfone volta no chat com este caminho (PR separada).

### 006.5 retention (TTL 7 dias — cobertura de artefatos)

1. `RetentionPurger` roda no start + a cada 24h, expurga DB + arquivos +
   órfãos por mtime. Critérios de auditoria com prova:
   - conversa (`chat_messages`) e áudio de chat (`chat_audio`) purgados junto
     da sessão (teste: sessão velha → listChat vazio e getChatAudio 404);
   - jobs e artefatos expirados removidos do disco (teste: arquivo some);
   - `chat/greeting` de sessão expirada → 401 (sessão não é recriada pelo
     acolhimento).
2. Confirmar no ambiente: nenhuma cópia de artefato fora de
   `MEMORIAL_ARTIFACT_DIR` (Coolify volume) — auditoria do deploy anexada.

### 006.6 release (publicação)

1. Uma PR por frente, na ordem: `006.2 chat-security` (rate limits + headers +
   limites de campo) → `006.1 chat-flow` (reinício de pedido) → `006.4
   voice-upload` → `006.5 retention` (só auditoria/provas, sem mudança de
   código se tudo passar).
2. Cada PR: teste de prova no diff + suite verde + revisão (reviewer).
3. Smoke pós-merge em produção anexado ao cartão da frente (conversa real
   gerando vinheta; rate limit observado em dev/staging não Production —
   não desabonar visitante real).

## Open Questions (nenhum bloqueia a ordem sugerida)

- Limite exato das janelas de rate limit (valores estão como "ex." — o
  implementador da frente `006.2` decide com teste; valores entram em env
  configurável com default conservador).
- Credencial Whisper Groq: se o ambiente não tiver a env do OmniRoute no
  Coolify, a frente `006.4` bloqueia na emissão da credencial (Kevinny).

## 006.7 confirmação visual de música (ordem do Kevinny, 28/12/2026)

1. **Prévia de link estilo WhatsApp (site):** quando a mensagem (do agente OU
   do visitante) traz URL do YouTube, o chat renderiza card de prévia dentro
   da bolha — thumbnail grande, título, canal e duração. Dados SEMPRE do
   payload da busca de música (ytdlp search devolve title/uploader/thumbnail/
   duration) — nunca scraping do link no cliente. Link sem candidato → o
   texto fica com o link cru (degradação suave). Implementado em
   `src/lib/linkPreview.ts` + `src/components/LinkPreviewCard.tsx`.
2. **Regra de coleta (SOUL do memorial-atendimento):** pedido de música (com
   ou sem cantor) → `buscar_musica` retorna top 3 → o agente manda NO CHAT o
   link do melhor candidato (o site mostra a prévia) e pergunta «é essa
   mesma?». Sem cantor informado: oferece as opções («encontrei X e Y,
   prefere qual?»). Confirmar só com «sim»/equivalente claro; se o visitante
   disser que não é, apresentar a próxima opção e repetir a pergunta. Só
   chamar `confirmar_musica` após o sim — a URL confirmada entra no hash.
3. **Indicador de turno:** enquanto o agente processa (turnos de 18–45 s), o
   chat mostra «processando…» com três pontinhos que aparecem em sequência
   (1º → 1º+2º → os 3) e recomeçam — do design do chat, não do agente.

## 006.8 agente pede a foto no chat (SPEC 008 p2, pedido do Kevinny 02/01/2027)

1. **Envelope:** nova chave opcional `pedir_foto` (booleano). Só `true` liga a
   zona de upload; ausente/`false`/malformado é ignorado e o turno nunca quebra
   (padrão tolerante de `choices`/`example`/`correct`). `ENVELOPE_KEYS` em
   `server/src/services/agentEnvelope.ts` segue como fonte única; parser em
   `server/src/services/chatPedirFoto.ts`. Envelope antigo (sem a chave) mantém
   o comportamento atual. Doc: `docs/chat-voz-whatsapp.md` ("O agente pede a
   foto no chat").
2. **Chat leigo:** com `pedir_foto: true` o `ChatScreen` mostra uma zona grande
   no fluxo ("Toque aqui para enviar a foto dele(a)", `accept="image/*"`, toque
   único) além do botão "Anexar foto"; o modal de enquadramento (arrastar +
   zoom, **sem slider de X/Y**) abre na hora e a foto viaja como hoje
   (`attachedPhoto` → `fotoUrl`). A zona some quando a foto já está anexada e
   não persiste entre turnos. `readPedirFoto` em `src/lib/whatsappChat.ts`.
3. **Sugestão, nunca exigência:** o agente sugere ("se você quiser, pode me
   enviar uma foto dele(a)"); sem foto o fluxo segue com o placeholder do
   modelo. O agente não recebe pixels nem ferramenta MCP nova.
4. **Dados completos na página:** `GET /sessions/:id` devolve `progress` (o que
   o agente já coletou, mesmo sem card); "Personalizar Homenagem" preenche
   nome/datas/frase/cerimônia pelo card ou pelo `progress` (`artesPrefillDaSessao`)
   e modelo/enquadramento pelo código da arte (`arteCodigoPrefill`) — ajustar e
   gerar sem redigitar.
5. **Provas:** `server/test/chatPedirFoto.test.ts`, `src/screens/pedirFoto.test.mjs`,
   `src/lib/ux.test.mjs`, `src/lib/whatsappChat.test.mjs` e o E2E
   `scripts/e2e_spec008_p2_pedir_foto.mjs` (cenários a–d).

