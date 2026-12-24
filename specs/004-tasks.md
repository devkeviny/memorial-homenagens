# TASKS: ETAPA 5 — BANCO DE DADOS SUPABASE E INTEGRAÇÃO FRONT-END
Projeto: Memorial de Homenagens (devkeviny/memorial-homenagens)
Data: 2026-11-26 · **Revisado em 2026-12-24 (Security) — subordinado a `specs/005-memorial-ptbr/R3-RECONCILIACAO.md`.**
Status: REVISTO (R3) — as tarefas abaixo descrevem o alvo R3; a redação original de 2026-11-26
(anon direto do browser + fallback localStorage como fonte de verdade) foi **substituída**.
Parecer e evidências da revisão: `specs/005-memorial-ptbr/rls-audit-2026-12-24.md`.

## Estado da frente Supabase/RLS (Security, 2026-12-24)
- [x] DDL R3 reescrito: `specs/004-supabase-schema.sql` (sessão + posse por Bearer; `anon` sem
      privilégio; `service_role` só no backend; RLS ligada e forçada; retenção 7 dias).
- [x] Harness de validação real: `scripts/verify_supabase_rls.sh` (+
      `scripts/sql/memorial_rls_selftest.sql`, `scripts/sql/memorial_roles_bootstrap.sql`) —
      23/23 PASS em Postgres 16 descartável.
- [ ] **Aplicar o DDL em projeto Supabase real:** bloqueado — o projeto do memorial
      (`gypaqfehrjsimqgpfgqs`, "Memorial Vinhetas") não existe mais no Supabase: DNS
      `NXDOMAIN` e ausência na lista de projetos do PAT (`GET /v1/projects` devolve só
      `bpxfbcpmhvtjqyqauqez`). R3/brief: **não recriar** o projeto antigo sem decisão de Kevinny.
- [ ] **Cliente R3:** trocar `src/lib/supabase.ts` (anon direto, `insert`/`delete`/`select('*')`
      do browser) pelo consumo de `/api/memorial/*` via `memorialApi.ts` (Bearer de sessão) e
      mover a escrita para o backend — tarefa de `@coder` (T2.3).

## Lista de Tarefas Atômicas (alvo R3)

### Tarefa 1: [Coder] Persistência R3 via `memorial-api` (substitui o "anon direto")
- **Assignee:** `@coder`
- **Workspace:** `/opt/projects/memorial-homenagens` (branch `bot/hermes-mem005-r3`)
- **Responsabilidades:**
  1. Backend `memorial-api` com credencial `service_role` (env, nunca no bundle) persistindo
     `memorial_sessions`, `memorial_messages` e `memorial_homenagens` do schema R3
     (`specs/004-supabase-schema.sql`), sempre com `session_id` da sessão autenticada.
  2. Remover/substituir `src/lib/supabase.ts` (legado): nenhum `VITE_SUPABASE_ANON_KEY` no
     cliente, nenhum `insert`/`delete`/`select('*')` direto do browser, nenhum `data:` base64 em
     `artes` (guardar só referência de artefato).
  3. `HistoricoScreen.tsx` (T2.3) lê `GET /api/memorial/history` da própria sessão;
     `localStorage` apenas como cache rotulado.
  4. Manter `npm run build` 100% limpo.

### Tarefa 2: [Reviewer] Auditoria Adversarial Ponta a Ponta
- **Assignee:** `@reviewer`
- **Dependência:** Tarefa 1 ([Coder])
- **Responsabilidades:**
  1. Conferir que `dist/` e o bundle não contêm `service_role`, `sb_secret_`, `sb_publishable_`
     nem `VITE_SUPABASE_*`.
  2. Rodar `bash scripts/verify_supabase_rls.sh` no SHA revisado e exigir 23/23 PASS.
  3. Provar por HTTP que a chave anônima/publicável não lê nem escreve nas tabelas
     `memorial_*` do projeto alvo (quando existir projeto aplicado).
  4. Executar browser real (Chromium CDP) e validar o fluxo completo: Home -> Artes/Chat ->
     Geração -> Histórico.
  5. Capturar screenshots reais comprovando persistência e renderização no histórico.
  6. Emitir veredito final da Etapa 5.
