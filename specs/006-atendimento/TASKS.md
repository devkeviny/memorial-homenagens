# Tasks: 006 — Atendimento do Memorial

Fonte: PLAN.md. Cada tarefa vira um cartão kanban com PR própria.

- [ ] Task 1 (chat-security.1–2): rate limit chat + sessions
  - Acceptance: 429 + retry-after nas duas rotas; envs sobrescrevem; janela por sessão/IP.
  - Verify: rateLimit.test.ts (HTTP real) + suíte verde.
  - Files: app.ts, http/rateLimit.ts, config/env.ts, server/test/rateLimit.test.ts.

- [ ] Task 2 (chat-security.3,5,6): limites por campo + headers + CORS + sem segredo em erro
  - Acceptance: máximos por campo (422, sem card); nosniff/DENY/CORS restrito; erro de gateway sem apiKey.
  - Verify: atendimentoFormato.test.ts + chatRoute.test.ts com asserts novos.
  - Files: atendimentoService.ts, app.ts, config/env.ts, testes.

- [ ] Task 3 (chat-flow.2): reinício de pedido na mesma sessão
  - Acceptance: 2ª vinheta por PATCH+confirm na mesma sessão; job anterior preservado.
  - Verify: atendimento.test.ts + vinhetaService.test.ts com cenário novo.
  - Files: atendimentoService.ts, vinhetaService.ts, sqliteStore.ts, testes.

- [ ] Task 4 (auditoria 006.2.4/006.3/006.5): suíte de auditoria com prova
  - Acceptance: 403 cruzado por rota, 401 sem chave, log sem conteúdo, token só em hash, retention cobre conversa+áudio+arquivos.
  - Verify: auditoriaSeguranca.test.ts + relatório PASS/FIXED no PR.
  - Files: server/test/auditoriaSeguranca.test.ts (+ correções mínimas).

- [ ] Task 5 (voice-upload 006.4): upload de áudio + Whisper Groq via OmniRoute
  - Acceptance: endpoint por sessão com tetos; transcrição validada; microfone no chat.
  - Verify: teste HTTP com fake (200/401/413/429); smoke real pendente de credencial.
  - Files: routes/, services/whisperTranscribe.ts, config/env.ts, memorialApi.ts, ChatScreen.tsx.
  - BLOQUEIO: credencial Groq/OmniRoute (Kevinny).

- [ ] Task 6 (release 006.6): smoke final em produção
  - Acceptance: conversa real gerando vinheta pós-merge; provas anexadas.
  - Verify: anexo no cartão.
