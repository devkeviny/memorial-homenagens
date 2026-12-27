# Plan: 006 — Atendimento do Memorial

Spec: `specs/006-atendimento/SPEC.md` (autoridade vinculante). Capability map:
`CAPABILITY-MAP.md`. Ordem do build order: session-auth → chat-security →
chat-flow → voice-upload → retention → release.

## Global Constraints

- Testes de prova no diff de cada PR (servidor em HTTP real via socket quando
  toca rota; cliente espelhado em `.test.mjs`).
- Suíte inteira verde antes do commit final de cada tarefa
  (`npm run test:server && npm run test:client`).
- Logs só com metadados (`safeLog`); nenhum conteúdo de conversa, dado do
  falecido ou segredo em log/payload de erro.
- Rate limits por env configurável com default conservador; 429 com `retry-after`.
- Nada de dependência nova sem justificar na PR (ideal: zero dependências).

## Task 1: Rate limit no chat e na criação de sessão (chat-security.1–2)

- Acceptance: middleware leve de janela em memória (map sessionId|IP → contagem
  com reset), 429 + `retry-after`; chat ≤ default 20/min por sessão; sessions
  ≤ default 10/10min por IP; envs `MEMORIAL_CHAT_RATE_*` sobrescrevem.
- Verify: teste HTTP real — 30 mensagens rápidas na mesma sessão → 429 a partir
  do teto com retry-after; criação de sessão em rajada → 429; IP diferente não
  herda janela. Suíte completa verde.
- Files: `server/src/app.ts`, novo `server/src/http/rateLimit.ts`, novo
  `server/test/rateLimit.test.ts`, `server/src/config/env.ts`.

## Task 2: Limites de tamanho por campo do state + headers de segurança (chat-security.3, 5, 6)

- Acceptance: cada campo string do `state` com máximo (nome 200, cidade 120,
  mensagem 2000, datas fixas); excedente → `invalid_data` 422 mantendo o turno
  salvo (acolhimento, sem card); `X-Content-Type-Options: nosniff` em toda
  resposta JSON, `X-Frame-Options: DENY` no handler geral; CORS: só o domínio do
  site em `Access-Control-Allow-Origin` (env `MEMORIAL_ALLOWED_ORIGIN`), sem `*`.
  Auditoria: erro de gateway não vaza apiKey/baseUrl (assert no corpo e no log).
- Verify: testes novos em `atendimentoFormato.test.ts` (campos longos) e
  `chatRoute.test.ts` (headers em todas as respostas, CORS cross-origin).
- Files: `server/src/services/atendimentoService.ts`, `server/src/app.ts`,
  `server/src/config/env.ts`, testes citados.

## Task 3: Reinício de pedido na mesma sessão (chat-flow.2)

- Acceptance: quando o visitante pede outra homenagem com sessão em
  `done`/dados completos, o serviço sinaliza reinício (estado volta a
  `collecting` preservando histórico, dados limpos ou nova rodada sobre os
  mesmos campos) via sinal explícito do agente ou escolha do visitante; a
  segunda vinheta segue exigindo PATCH + confirmar (novos receipt/token); job
  anterior intocado.
- Verify: teste serviço + HTTP: segunda vinheta gerada na mesma sessão, job
  anterior preservado, card novo só após confirmar de novo.
- Files: `server/src/services/atendimentoService.ts`,
  `server/src/services/vinhetaService.ts`, `server/src/store/sqliteStore.ts`,
  testes `atendimento.test.ts`, `vinhetaService.test.ts`.

## Task 4: Auditoria de segurança com prova (006.2.4, 006.3, 006.5)

- Acceptance: suíte de auditoria nova que prova, por rota: token de outra
  sessão → 403; recibo cruzado → 403; ferramenta interna sem chave → 401;
  snapshot de log sem substring do texto do visitante; token nunca em texto
  claro no banco; retention purga conversa/áudio/jobs/arquivos de sessão
  expirada (teste integração com relógio controlado). Corrigir o que falhar
  nesta mesma tarefa.
- Verify: `server/test/auditoriaSeguranca.test.ts` verde; relatório de
  auditoria (achados PASS/FIXED) anexado ao PR.
- Files: `server/test/*` (e correções mínimas se algum ponto falhar).

## Task 5: Upload de áudio do visitante (006.4) — BLOQUEADA por credencial

- Acceptance: endpoint `POST /api/memorial/chat/audio` por sessão (≤2 MB, mime
  de áudio, rate limit próprio), transcrição Whisper Groq via OmniRoute no
  servidor, texto validado igual a `message`; botão de microfone no chat.
- Verify: teste HTTP com fake do provedor (sem rede) para os 4 caminhos
  (200/401/413/429); smoke real só com credencial emitida.
- Files: `server/src/routes/`, `server/src/services/whisperTranscribe.ts`,
  `server/src/config/env.ts`, `src/lib/memorialApi.ts`,
  `src/screens/ChatScreen.tsx`.
- BLOQUEIO EXTERNO: requer credencial Groq/OmniRoute emitida pelo Kevinny no
  Coolify. Implementar com fake e deixar smoke marcado.

## Task 6: Smoke final de produção (006.6)

- Acceptance: conversa real gerando vinheta em produção após os merges;
  provas anexadas (MP3/transcrição + relato).
- Verify: anexo no cartão da release.
