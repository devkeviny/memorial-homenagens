# Memorial 005 R3 — reconciliacao de precedencia

**Status:** decisao documental aplicada na F0.2; nao e aprovacao de F1 nem de publicacao.
**Precedencia:** R3 (esta pasta e DECISOES-005-R3.md) > R2 (DECISOES-005-R2.md, plan.md, tasks.md) > especificacao antiga (spec.md, specs 002/004).
**Baseline recuperada:** 8dbde3aa84446f0f264d3f41f6725ab5a6deadeb (T7B2), descendente de a49f189; ver f0.md no scratch do Coder.

## Decisoes R3 que substituem R2/antiga

### 1. Supabase obrigatorio e estado por sessao
Substitui o item R2 "Sem Supabase nesta fatia" (plan.md secao 1.4) e a separacao antigo/local de 004.

- Mensagens e estado do atendimento devem ser persistidos no Supabase.
- Sessao persistente no mesmo navegador: reabrir retoma o atendimento; corrigir um dado atualiza a versao; o agente nao repete perguntas ja respondidas.
- Isolamento A/B: uma sessao nao le nem altera dados de outra; posse validada no servidor.
- Retencao de 7 dias para homenagens e arquivos, incluindo backups; restore testado sem ressuscitar expirados.
- O SQL de specs/004-supabase-schema.sql NAO deve ser aplicado: as policies de leitura, insercao e exclusao publicas (USING (true)) contradizem R3. Qualquer schema precisa de posse por sessao/Bearer e RLS verificada.
- src/lib/supabase.ts e legado (anon direto + fallback localStorage) e nao satisfaz R3; o historico atual de HistoricoScreen.tsx continua local.

### 2. Atendimento com skill e canal restrito
Substitui/complementa R2 e spec.md secao 3.3:

- Carregar memorial-audio-client no perfil memorial-atendimento.
- Consultar vozes e acionar o audio-service somente por ferramenta/API restrita mediada pelo memorial-api, com confirmacao versionada no site. Sem rede livre ou segredos no modelo.
- Sem opcoes de voz: apresentar narracao padrao PT-BR e gerar apos confirmacao, sem inventar voice_id. Se a voz escolhida sumir, atualizar o card para o padrao e reconfirmar.
- Fish permitido; OmniVoice disponivel como alternativa de projeto. Sotaque so por escuta de texto ficticio; nao transmitir amostras ou dados pessoais externamente sem autorizacao.
- Sem clonagem familiar e sem amostras nesta etapa.

### 3. Reemissao e player privado
- Reemissao controlada apenas para recuperar o mesmo arquivo apos falha de transferencia: posse, limite, expiracao, auditoria e invalidacao do acesso anterior; verificar suporte real; nunca duplicar sintese.
- Player: fetch autenticado + URL temporaria em memoria, revogada ao trocar/sair. Sem token na URL, sem chime, sem speechSynthesis, sem player antes de done.

### 4. Infra final e aceite
- Infra/seguranca de producao so depois de todos os testes, sem suspender controles durante o desenvolvimento.
- Aceite R3: provar skill carregada e canal efetivo; catalogo vazio e preenchido; edicao sem POST; confirmacao com um unico job; audio real autorizado; escuta PT-BR; replay; expiracao/7 dias; isolamento A/B; restore sem ressurreicao; zero egress/fallback.
- Sem push, merge, deploy, banco remoto, rotacao de credenciais ou contato com perfis nesta tarefa.

## Limite explicito (superado apenas para o runtime local da F1)
**Ate a F0.2, F1 nao estava implementada.** A baseline recuperada so provava codigo e testes unitarios/loopback de T7B2. A secao "Evidencia F1" abaixo registra o corte local entregue em 2026-12-14 (T1.1-T1.3 + portabilidade). Runtime HTTP completo, Supabase/RLS R3, adapters de perfil/audio, catalogo, player, reemissao, retencao/backup e E2E de producao seguem abertos.

## Evidencia F1 (2026-12-14, Coder, task t_ec04e389)

Escopo entregue no corte vertical unico (a-d), com evidencia local real. NAO ha push/merge/deploy, audio real, Supabase real, banco remoto ou contato com memorial-atendimento.

- T1.1: `CardData` ganhou `voice_profile_id`, `voice_revision`, `engine`; `resolveVoiceSelection` define modo explicito `default_pt_br` (sem voice_id inventado) ou `catalog`; hash canonico inclui a combinacao; edicao de dados/voz incrementa `data_version` e limpa confirmacao (CT-02).
- T1.2: catalogo `pendente|homologado|revogado` em memoria e SQLite; `GET /api/memorial/voices` retorna somente homologadas, `default_mode` explicito, `preselected:null`, sem audio/transcricao; pendente/revogada/desconhecida e revogacao pos-confirmacao falham fechado e exigem novo card (testes `voiceCatalog.test.ts`).
- T1.3: `createMemorialRuntime(options)` sem listener interno + `server.ts`; rotas canonicas, Bearer opaco por hash, posse A/B 401/403/404, JSON 16 KB (413 sem derrubar o servidor), logs opacos com rota canonica.
- CT-01/02/03/04/05/06: `npm run test:server` 50/50, incluindo loopback `f1Runtime.test.ts` (health, vozes, catalogo vazio/cheio, posse A/B, 16KB, flag off 503 sem consumo, concorrencia 1 job + 7 replays, bytes identicos em downloads repetidos).
- Portabilidade: `test:artes` e `test:perfil:instalador` usam `HERMES_HOME`/`TMPDIR` sem home antigo; ambos PASSAM.
- Demais: `npm run build` 0; `node --test src/lib/memorialApi.test.mjs src/screens/ct03.test.mjs` 7/7; `test:supabase` 4/4 (MOCK local, nao prova Supabase); `test:audio:trava` 0 (para na confirmacao).
- `dist-server`, `dist`, `node_modules` permanecem ignorados; segredos nao foram adicionados.

### Pendencias reais F2-F5
Supabase/RLS R3, adapter real de atendimento/perfil, adapter de audio/motor real, player privado, retencao/backup/restore, E2E visual e infra de producao seguem abertos. Nao marcar T1.4/T2+ como concluidos.
