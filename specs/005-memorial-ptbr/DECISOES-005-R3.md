# Memorial 005 R3 — decisoes aplicadas na F0.2

Data: 2026-12-13. Tarefa t_f5550809. Kevinny autorizou a execucao da recuperacao em base isolada.

Estas decisoes prevalecem sobre R2/antiga e sao documentais. A F1 continua nao implementada.

1. Supabase e obrigatorio para mensagens e estado por sessao persistente no mesmo navegador. Reabrir retoma; corrigir dado versiona; o agente nao repete perguntas ja respondidas.
2. Isolamento A/B e posse por sessao sao obrigatorios. O schema 004 com policies publicas nao deve ser aplicado.
3. Retencao de 7 dias para homenagens e arquivos, tambem em backups; restore nao pode ressuscitar expirados.
4. memorial-audio-client deve ser carregada no atendimento; voz/sintese somente por API restrita mediada pelo memorial-api apos confirmacao versionada. Sem rede livre ou segredos para o modelo.
5. Sem amostras: PT-BR padrao quando nao houver voz, sem inventar voice_id; Fish permitido; sem clonagem familiar.
6. Reemissao controlada recupera o mesmo arquivo, sem duplicar sintese, com posse, limite, expiracao, auditoria e invalidacao do acesso anterior.
7. Player privado por fetch autenticado e URL temporaria em memoria; sem token na URL.
8. Infraestrutura/seguranca final somente apos todos os testes; controles nao sao suspensos no desenvolvimento.

## Evidencia de recuperacao (nao e aceite funcional)

- a49f189 para 8dbde3a fast-forward exato. 8dbde3a contem os deltas T7B2 de cliente e servidor.
- npm ci 0; build:server 0; test:server 38/38; cliente+CT03 7/7; npm run build 0.
- test:supabase 4/4 (mock local, nao prova Supabase); test:audio:trava 0 (para na confirmacao).
- test:artes e test:perfil:instalador falham por caminho hardcoded de home do ambiente antigo; nao sao regressoes T7B2.
- Detalhes em f0.md (scratch do Coder, handoff incremental).
