# SPECIFICATION: ETAPA 5 — BANCO DE DADOS SUPABASE E INTEGRAÇÃO FRONT-END
Projeto: Memorial de Homenagens (devkeviny/memorial-homenagens)
Data: 2026-11-26 · **Revisado em 2026-12-24 (Security) — subordinado a `specs/005-memorial-ptbr/R3-RECONCILIACAO.md` (R3 > R2 > 004).**
Status: REVISTO (R3)

> **Mudança de premissa (R3, 2026-12-13):** o schema 004 de 2026-11-26 concedia a `anon`
> `SELECT true`, `INSERT true` e `DELETE true`. Qualquer visitante com a chave publicável
> apagava a tabela inteira. R3 §1 é explícito: *"O SQL de specs/004-supabase-schema.sql NAO
> deve ser aplicado: as policies de leitura, insercao e exclusao publicas (USING (true))
> contradizem R3. Qualquer schema precisa de posse por sessao/Bearer e RLS verificada."*
> Este documento e `specs/004-supabase-schema.sql` foram reescritos para esse modelo em
> 2026-12-24. Parecer e evidências: `specs/005-memorial-ptbr/rls-audit-2026-12-24.md`.

## 1. Visão Geral
A Etapa 5 é a última etapa do roadmap do Memorial de Homenagens. Ela integra a aplicação front-end com persistência remota no **Supabase** e unifica todos os fluxos. Conforme R3 §1, **Supabase é obrigatório** para mensagens e estado do atendimento por sessão (o "fallback local apenas" da versão de 2026-11-26 não vale mais como fonte de verdade).
1. **Atendimento / Chat:** Coleta de dados com o perfil isolado `memorial-atendimento` e acionamento do `audio-service` (mediado pelo `memorial-api`).
2. **Geração de Áudio:** Vinheta narrada solene (WAV/MP3) com confirmação explícita do usuário.
3. **Geração de Artes:** Feed 3:4 e Stories 9:16 gerados via Canvas em alta resolução.
4. **Persistência (R3):** sessão, mensagens e homenagem concluída, com posse por sessão:
   - `memorial_sessions`: `session_id` (opaco), `token_sha256`, `status`, `data_version`,
     `card_data` (jsonb ≤ 16 KB), `gateway_session_id`, `created_at`, `updated_at`, `expires_at`.
   - `memorial_messages`: `session_id` (FK), `role` (`user`/`assistant`), `content` (1–8000), `created_at`, `expires_at`.
   - `memorial_homenagens`: `id` (UUID), `session_id` (FK), `nome_falecido`,
     **`data_nascimento` / `data_falecimento`** (texto ≤ 32 — corrigido: a versão anterior
     dizia `ano_nascimento` / `ano_falecimento`, que nunca existiram no schema nem no cliente),
     `cidade_cerimonia`, `local_cerimonia`, `horario_cerimonia` (`America/Sao_Paulo`),
     `mensagem_homenagem`, `audio_url`, **`artes`** (jsonb ≤ 32 KB com `feed_3x4`,
     `stories_9x16`, `perfil` — corrigido: antes dizia `artes_urls`), `status`
     (`rascunho`/`concluido`), `created_at`, `expires_at` (7 dias).
5. **Histórico Front-end (`HistoricoScreen`):** passa a consultar `GET /api/memorial/history` do
   `memorial-api` (R3 §1; `specs/005-memorial-ptbr/tasks.md` T2.3); `localStorage` é cache
   rotulado, nunca fonte de verdade.

## 2. Contrato de Conexão com Supabase (R3)
- **Borda única:** o navegador fala **somente** com `/api/memorial/*` do `memorial-api`
  (`specs/005-memorial-ptbr/plan.md` §1.1 e §3). O frontend **não** usa `VITE_SUPABASE_ANON_KEY`
  nem qualquer chave do Supabase; `src/lib/supabase.ts` é legado declarado (R3 §1).
- **Credenciais:**
  - `service_role` (secret) — vive **apenas** no backend `memorial-api`; nunca em bundle,
    repositório, log ou payload. É o único papel com escrita em produção.
  - `anon` (publishable) — **sem privilégio algum** no schema do memorial (`REVOKE ALL` + RLS,
    nenhuma policy). Não é distribuída a cliente do memorial.
- **Posse por sessão:** `session_token` opaco vai via `Authorization: Bearer` na API; o banco
  guarda só `token_sha256` (hex). A policy de RLS para `authenticated` compara o claim
  `memorial_token` do JWT a `token_sha256` — sem claim ou token errado, zero linhas.
- **RLS:** habilitada e **forçada** nas três tabelas; nenhuma policy para `anon`/`public`.
- **Retenção:** 7 dias por `expires_at`, com `public.memorial_purge_expired()` (só
  `service_role`) e execução obrigatória após restore de backup (R3 §1).
- **Fallback Resiliente:** falha de rede/Supabase não quebra a UI; o erro é honesto e o cache
  local é rotulado como cache (nunca simula persistência remota).
- **Validação:** `bash scripts/verify_supabase_rls.sh` (Postgres 16 descartável) prova
  anon bloqueado, posse A/B, fail-closed sem claim, constraints e purge de 7 dias.

## 3. Critérios de Aceite para Etapa 5 (R3)
1. **Cliente:** `src/lib/memorialApi.ts` (Bearer de sessão) é o cliente; `src/lib/supabase.ts`
   legado deve ser removido/substituído (T2.3) — nenhum acesso direto do browser ao Supabase.
2. **Schema SQL Documentado:** `specs/004-supabase-schema.sql` (R3, 2026-12-24) + harness
   `scripts/verify_supabase_rls.sh` com todos os testes PASS.
3. **Integração no ChatScreen:** estados/card vêm do `memorial-api`; persistência no Supabase
   ocorre server-side (posse por sessão), não no browser.
4. **Integração no HistoricoScreen:** `GET /api/memorial/history` da própria sessão; replay de
   áudio por fetch autenticado; `localStorage` só como cache rotulado.
5. **Compilação e Build:** `npm run build` com saída exit 0 sem erros de TypeScript ou bundle.
6. **Auditoria Adversarial:** Bot Reviewer valida em browser real (Chromium CDP) a criação,
   persistência e visualização no histórico, e confere que o bundle não contém chave alguma.
