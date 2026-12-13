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

## Limite explicito
**F1 nao esta implementada.** A baseline recuperada so prova codigo e testes unitarios/loopback de T7B2. Runtime HTTP completo, Supabase/RLS R3, adapters de perfil/audio, catalogo, player, reemissao, retencao/backup e E2E seguem abertos.
