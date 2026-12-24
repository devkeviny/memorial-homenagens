# Memorial 005 — Tarefas de implementação e aceite (proposta)

**Status:** lista de tarefas planejadas; **nada implementado ou executado**. Todos os itens permanecem abertos até autorização por etapa do Kevinny e verificação com evidência real.

## Fase 0 — Recuperação do checkpoint e baseline
- [ ] **T0.1** (Coder/Sage) Localizar e preservar objetos Git, worktrees, diffs e staging históricos (`a49f189`, `83a1c81`, `14f3abb`, `8dbde3a`, backups locais); registrar SHAs e hashes sem presumir perda.
  - *Verificação:* `git rev-parse HEAD`, `git diff --stat`, inventário de hashes; código limpo sem `node_modules` em staging.
- [ ] **T0.2** (Coder) Reconstituir em worktree isolada apenas os deltas ausentes de T7B2/runtime (tanto em `src/` quanto em `server/src/`) e validar toolchain local.
  - *Arquivos:* `server/src/*`, `src/lib/memorialApi.ts`, `src/screens/{ChatScreen,HistoricoScreen}.tsx`, `src/types.ts`, `src/screens/ct03.test.mjs`.
  - *Verificação:* `npm run test:server`, `node --test src/lib/memorialApi.test.mjs src/screens/ct03.test.mjs`, `npm run build` em saída limpa.
- [ ] **T0.3** (Reviewer + Gate) Revisar o SHA reconstituído com dependências acessíveis; **parar e pedir OK do Kevinny** antes de F1.

## Fase 1 — Runtime HTTP local e trava completa
- [ ] **T1.1** (Coder) Reconciliar `CardData`, `ConfirmationCard` e campos de voz (`voice_profile_id`, `voice_revision`, `engine`) no hash canônico e na validação de confirmação; eliminar divergência de `atendimento.md` mantendo `/api/memorial/*` como única borda.
  - *Arquivos:* `server/src/types.ts`, `server/src/services/{atendimentoService,vinhetaService}.ts`, `server/src/store/{sessionStore,sqliteStore,memoryStore}.ts`.
  - *Verificação:* CT01 (sem confirmação → 409, zero `JobPort`), CT02 (alterar dado ou voz invalida token).
- [ ] **T1.2** (Coder) Implementar catálogo de vozes homologadas somente leitura no runtime público (`pendente|homologado|revogado`), bloqueando pré-seleção, voz padrão e perfil revogado/ausente.
  - *Arquivos:* `server/src/catalog/voiceCatalog.ts` (novo), `server/src/routes/voices.ts` (novo), `server/src/services/vinhetaService.ts`.
  - *Verificação:* teste unitário/loopback provando 409/422 para perfil pendente, revogado ou desconhecido e `JobPort.calls === 0`.
- [ ] **T1.3** (Coder) Montar `createMemorialRuntime` em `server/src/app.ts` + entrypoint em `server/src/server.ts`, expondo `/api/memorial/{sessions,sessions/:id,chat,sessions/:id/data,sessions/:id/confirm,vinheta/generate,jobs/:id,history,artifacts/:id,voices}` e `/healthz`, Bearer, posse por sessão, limite 16 KB e logs opacos.
  - *Verificação:* testes HTTP em porta efêmera loopback para CT01..CT06, posse A/B (401/403), `AUDIO_SERVICE_ENABLED=false` → 503 sem consumir token, concorrência `202 replayed:true`, `npm run test:server`.
- [ ] **T1.4** (Reviewer + Gate) Revisar runtime local no SHA exato; **parar e pedir OK do Kevinny**.

## Fase 2 — Frontend integrado, artes e mídia
- [x] **T2.1** (Coder) Atualizar `src/lib/memorialApi.ts` para estado da sessão, histórico, catálogo de vozes, fetch autenticado dos bytes do áudio e guarda contra rejeição persistente/concorrência.
  - *Verificação:* `node --test src/lib/memorialApi.test.mjs`, teste de rejeição 401 e validação estrita de URL.
  - *Evidência (24/dez/2026):* `getState`/`patchData` validam o envelope real (session_id, data_version inteiro, status); `getHistory` (bearer, jobs validados), `getVoices` (sem token, `preselected: null`, item inválido → `invalid_response`), `fetchArtifactBytes` (id canônico validado ANTES do fetch, Bearer no header, token nunca na URL, 401/403/JSON tratados). Guardas: promise única de sessão (3 chamadas concorrentes → 1 POST /sessions) e rejeição persistente por storage + instância (token rejeitado não reutilizado mesmo com `removeItem` lançando). `node --test`: 6 testes originais + 8 novos, 36/36 no total (`npm test`).
- [x] **T2.2** (Coder) Integrar `ChatScreen.tsx`: hidratação ao recarregar, conversa real, card `confirmation_card.data`, edição que invalida versão, seleção explícita de voz aprovada, polling manual/controlado, player por bytes baixados e erros honestos.
  - *Verificação:* `ct03.test.mjs` + testes de contrato; zero `simulateProcessingResponse`, chime, `speechSynthesis` ou `00:42`.
  - *Evidência (24/dez/2026):* lógica pura extraída e testada em `src/lib/chatState.ts` (+7 testes: `readChatResponse`, `parseConfirmationCard`, `hydrateSession`, `jobView`, `nextPollDecision`, `describeError`) e `src/lib/voiceSelection.ts` (+6 testes: só `fish` aprovada, sem pré-seleção, bloqueio fail-closed, perfil+revisão+motor). Em Chromium headless real com `dist/` + memorial-api mock do contrato (`server/src/app.ts`), 24/24 checagens E2E PASS: conversa real em 2 turnos, card de `confirmation_card.data`, confirmação travada até escolher voz Fish, `PATCH /sessions/:id/data` invalidando a confirmação anterior, geração + polling manual com métricas reais do job (duck −20,29 dB, LUFS −13,37, 0:35), player por bytes autenticados, hidratação após reload (card + voz + último job restaurados do servidor). Zero erro de runtime no console; greps CT03 sem simulação/áudio local.
- [x] **T2.3** (Coder) Integrar `HistoricoScreen.tsx` com `GET /api/memorial/history`, fallback honesto de cache local rotulado, replay de áudio persistido e ausência de simulação/Supabase.
  - *Verificação:* `node --test src/screens/ct03.test.mjs src/lib/memorialApi.test.mjs` + `npm run build`.
  - *Evidência (24/dez/2026):* tela reescrita: histórico real do servidor (job_id, status, duração e métricas reais — sem data inventada), replay/download pelo fetch autenticado de bytes e fallback de cache local com selo "Cache local (não é o servidor)" + horário do cache; `grep` CT03 sem `supabase`/`saveHomenagem`. E2E Chromium: histórico do servidor listou `mem_job_e2e1` com "Vinheta pronta" e 0:35, replay habilitado após baixar bytes; com o servidor derrubado, "Atualizar" exibiu o banner de cache local rotulado em vez de fingir ser o servidor.
- [x] **T2.4** (Coder) Restaurar no Chat anexo de foto, editor de perfil (`src/screens/PerfilScreen.tsx` ou equivalente) e geração/download de artes (`TemplatesArtesScreen.tsx`, `src/utils/canvasHelper.ts`) nos formatos Feed 1080×1440 e Stories 1080×1920 (margem segura 150 px), e manter `Doe Pix` na barra sem botão flutuante duplicado.
  - *Verificação:* `npm run build` + `npm run test:artes` + validação de dimensões e inspeção visual em Chromium real (desktop/mobile).
  - *Evidência (24/dez/2026):* anexo de foto no Chat (input real → `ImageTouchModal` → foto recortada presa ao card), geração/download de Feed 1080×1440 e Stories 1080×1920 a partir do card + foto via `renderSolemnArtAsync` (canvas real: `naturalWidth×naturalHeight` = 1080×1440 e 1080×1920), editor de perfil (`EditorPerfilScreen`) e `TemplatesArtesScreen`/`canvasHelper` preservados. `npm run test:artes` PASS com PNGs validados por IHDR + ffprobe + PIL (Safe Area 150 px). Um único botão "Doe Pix" no DOM, dentro da barra do chat (`FloatingPixButton` continua oculto no chat). O teste de artes deixou de depender de caminho fixo de Chromium: resolve `CHROMIUM_BIN` → `/etc/hermes/chromium-executable-path` → `/opt/hermes/tools/chromium-*` → caminho legado.
- [x] **T2.5** (Coder) Etapa separada de microfone apenas para ditado/transcrição, com alternativa em texto e estados de permissão/erro; proibir uso para clonagem.
  - *Verificação:* teste unitário de estado/permissão em `ChatScreen.tsx` + `npm run build` + grep confirmando ausência de envio do áudio do mic para `/v1/voices`.
  - *Evidência (24/dez/2026):* máquina de estados pura em `src/lib/dictation.ts` (+6 testes: idle→requesting→listening→stop, permissão negada, sem microfone, sem fala, rede, navegador sem reconhecimento → `unavailable`, sempre com a alternativa em texto). `ChatScreen` usa apenas `SpeechRecognition` do navegador para transcrever no campo — sem `MediaRecorder`/`getUserMedia`/`AudioContext`, sem upload de áudio. Grep em todo `src/`: zero referências a `/v1/voices`, `ref_audio` ou clonagem. E2E Chromium: clique no microfone exibiu estado honesto ("Permissão de microfone negada pelo navegador. Você pode continuar digitando normalmente — o ditado é opcional.") com o campo de texto disponível.
- [ ] **T2.6** (Reviewer + Gate) Auditoria visual e funcional local com Chromium real; **parar e pedir OK do Kevinny**.

## Fase 3 — Infraestrutura, atendimento privado e segurança
- [ ] **T3.1** (SysOps + Gate) Decisões e provisionamento aprovado: serviço `memorial-api` no Coolify, volume persistente, backup consistente cifrado com cópia fora do host e restore testado, política de retenção/7 dias e TLS/rewrite Vercel.
  - *Parcial provado em 16/dez/2026:* serviço `memorial-api` no Coolify (build da branch, volume `memorial-data:/data`, `AUDIO_SERVICE_ENABLED=false`), domínio `memorial-api.kevinny.tech` com TLS (registro A no Cloudflare + labels Traefik), `/healthz` 200 público. Pendentes: backup cifrado fora do host + restore testado, retenção/7 dias aplicada, rewrite Vercel (Fase 5).
- [x] **T3.2** (Platform + SysOps + Gate) Provisionar `API_SERVER_KEY` no perfil `memorial-atendimento`, caminho privado backend→gateway (sem expor `127.0.0.1:8642`) e validar isolamento do perfil (zero ferramentas de escrita/áudio/memória global).
  - *Evidência 15–16/dez/2026:* chave escopada ao perfil (200 com a chave, 401 sem e com chave de outro perfil), `GET /v1/toolsets` → `enabled: []`, contrato `{reply,state}` na SOUL (voz canônica `voz-solene-feminina|masculina`, datas DD/MM/AAAA), gateway alcançável só pela rede interna `ai-agents-net` (porta não publicada no host).
- [x] **T3.3** (Coder) Implementar `ProfileAtendimentoAdapter` em `server/src/adapters/profileAtendimento.ts` usando `X-Hermes-Session-Id`/`X-Hermes-Session-Key`, timeout 10 s/120 s, sinalização `session_reset` e validação estrita do card, sem fallback heurístico.
  - *Evidência 16/dez/2026:* `npm run test:server` 56/56 (contrato com mock: session_reset, campo extra = 502, 401 sem retry, 5xx/timeout com 1 retry, voz natural normalizada, dado inválido salva turno sem card) + provas no caminho real contra o memorial-api deployado (conversa→card→confirmação→503 sem consumir, isolamento A/B 403/401, recusa de comando, vinheta imediata coleta, CT02 409).
- [ ] **T3.4** (Security + Reviewer + Gate) Auditar rotação de credenciais antigas, ausência de chaves no bundle (`git grep` + `dist/`), privacidade de logs e tela `PrivacidadeScreen.tsx` alinhada à retenção aprovada; **parar e pedir OK**.
  - *Parcial provado em 16/dez/2026:* grep em `dist/` + `dist-server/` sem valores de segredo (só nomes de env e fixtures de teste), bundle do front sem referências ao gateway, logs do serviço opacos (método/rota/status/duração, sem dados do visitante). Pendentes: rotação de credenciais antigas e `PrivacidadeScreen.tsx` alinhada à retenção (Fase 5).

## Fase 4 — Catálogo de vozes brasileiras e audio-service
- [x] **T4.1** (SysOps/Platform + Gate) Inspecionar no `audio-service` ativo os endpoints reais `/v1/voices`, `/v1/tts/jobs`, `/v1/jobs/:id`, resolução `voice_id`, autenticação, limites de upload, confirmação de zero egress no caminho OmniVoice e ausência de exposição pública direta ao worker.
  - *Evidência (16/dez/2026):* código do gateway/worker inspecionado (`gateway/app/main.py`, `workers.py`, `vinheta/router.py`, `confirmation.py`): `/v1/voices` e `/v1/profiles` vazios em produção; Fish = OpenRouter (egress de texto, `voice_id` do provedor, `ref_audio_b64` local ignorado); OmniVoice local em CPU sem egress; worker sem porta pública; download de job é de uso único com token; recibo `confirm_generate` HMAC vinculado ao digest exato do corpo, nonce de uso único, TTL 300 s.
- [x] **T4.2** (Coder) Implementar `AudioServiceJobAdapter` em `server/src/adapters/audioServiceJob.ts` com motor explícito `omnivoice`, perfil homologado, idempotência, polling até 600 s, download único imediato e gravação atômica antes de marcar `done` (sem fallback de voz/motor), além de comando/script administrativo de catálogo (`scripts/manage_voice_catalog.ts`).
  - *Decisão do Estúdio (16/dez/2026) que substitui "sem fallback":* **Fish primeiro, OmniVoice de fallback automático** (DECISOES-005-R3 item 5 vence o bloqueio do audio.md). O Fish do audio-service roda via OpenRouter — o texto da vinheta sai para a nuvem nesse caminho; o OmniVoice é o caminho local. Registrado para o gate da Fase 5.
  - *Evidência (16/dez/2026):* adapter + poller (600 s) + download único persistido antes do `done`; música no card/hash (catálogo e YouTube confirmado); reemissão idempotente (mesmo job/render); ajustes de apresentação com overrides clampados; ferramentas fechadas do agente (MCP `memorial-tools`) com trava por recibo; `npm run test:server` verde com testes negativos (sem confirmação = zero despacho, recibo falso recusado, CT02 por música, isolamento A/B no player).
- [ ] **T4.3** (SysOps + Kevinny) Cadastrar administrativamente as gravações autorizadas enviadas por Kevinny, gerar amostra em texto fictício (nomes, datas, horários e cidades) e registrar homologação por escuta PT-BR; Fish segue bloqueado salvo decisão e compatibilidade local comprovadas.
  - *Parcial (16/dez/2026):* amostras PT-BR geradas para escuta (Fish padrão, OmniVoice feminina/masculina) em `workspace/memorial-fase4/vozes/`; homologação por escuta é do Estúdio (registrar com `scripts/manage_voice_catalog.ts homologar`). Nenhuma gravação de referência foi enviada ainda; sem catálogo homologado, o card usa o modo PT-BR padrão.
- [ ] **T4.4** (Reviewer + Gate) Validar persistência após restart do `audio-service`, replay repetido de download no `memorial-api` após TTL do provedor, e revogação/exclusão inclusive em backup; **parar e pedir OK**.

## Fase 5 — Aceite final e publicação (somente com aprovação)
- [ ] **T5.1** (Reviewer) E2E completo em navegador real (desktop/mobile): atendimento real, card, edição, confirmação, voz homologada, áudio real autorizado, replay, histórico, foto, artes 1080×1440 e 1080×1920, microfone e Pix.
- [ ] **T5.2** (Kevinny Gate + Coder/SysOps) Push/PR em branch revisada → merge autorizado → deploy manual Vercel + Coolify → smoke test em produção + validação visual e plano de rollback.

## Matriz requisito → tarefa → evidência futura
| Requisito (`spec.md`) | Tarefas | Evidência exigida |
|---|---|---|
| Recuperação sem presumir perda | T0.1–T0.3 | Inventário SHAs/hashes, suítes e revisão |
| Borda única e runtime HTTP | T1.1, T1.3, T3.1 | Testes loopback, healthz, rewrite HTTPS |
| Atendimento isolado e retomada | T3.2, T3.3 | 401/5xx mapeados, sessão A/B, perfil sem tools |
| Trava versionada e idempotência | T1.1, T1.3 | CT01, CT02, CT06, concorrência 1 job |
| Vozes BR clonadas e escuta | T1.2, T4.1–T4.3 | Catálogo admin, zero fallback/egress, ata escuta |
| Persistência e player privado | T1.3, T2.1, T4.2, T4.4 | Bytes/hash, replay após TTL, zero `blob:`/`data:` como URL do servidor |
| Chat, foto, artes, histórico, mic, Pix | T2.2–T2.6, T5.1 | CT03, PNGs 1080×1440/1080×1920, screenshots E2E |
| Segurança, retenção e backup | T3.1, T3.4, T4.4 | Bundle sem chaves, restore testado, exclusão |
| Publicação controlada | T5.2 | PR revisado, SHA em prod e smoke real |
