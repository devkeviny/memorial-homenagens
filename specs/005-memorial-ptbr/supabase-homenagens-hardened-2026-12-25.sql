-- ==============================================================================
-- public.homenagens — ESTRUTURA MÍNIMA + RLS ENDURECIDA
-- Projeto Supabase: "Memorial Vinhetas" (ref gypaqfehrjsimqgpfgqs, sa-east-1)
-- Aplicado: 2026-12-25 (ordem do Kevinny 25/dez ~04:00Z, via Sage/@platform)
-- ==============================================================================
-- ESCOPO DESTA ETAPA (só estrutura):
--   - cria SOMENTE `public.homenagens` com as 12 colunas da spec 2026-11-26
--     (`specs/004-supabase-schema.sql` no commit 8011279 / 87caf1a) — sem drift
--     de nomes e sem colunas de outro spec (nada de `session_id`/`expires_at`).
--   - NÃO migra dados, NÃO liga o memorial-api, NÃO cria retenção/expurgo, NÃO
--     aplica o RLS R3 por sessão (`memorial_token`), que fica para outra etapa.
--
-- CORREÇÃO DE FUSO (achado M1 do parecer
-- specs/005-memorial-ptbr/rls-audit-2026-12-24.md:34-38):
--   o DDL legado usava `DEFAULT timezone('America/Sao_Paulo'::text, now())` numa
--   coluna `timestamptz` (deslocava ~3 h no instante real). Aqui:
--       created_at timestamp with time zone NOT NULL DEFAULT now()
--
-- RLS ENDURECIDA (substitui as 3 policies públicas do DDL legado):
--   - NÃO cria a policy de DELETE (`Exclusão pública de homenagens`,
--     USING (true) para anon) nem qualquer policy de UPDATE.
--   - `anon`/`authenticated`: no máximo SELECT e INSERT (privilégio + policy
--     `USING (true)` / `WITH CHECK (true)`), o mínimo que o app público precisa.
--   - `UPDATE`/`DELETE` só para `service_role` (privilégio + BYPASSRLS); para
--     anon/authenticated o privilégio é REVOGADO e não existe policy que o
--     conceda — as duas camadas fecham juntas.
--   - RLS habilitada (`pg_class.relrowsecurity = true`).
--
-- Idempotente: pode ser executado mais de uma vez sem erro nem efeito extra.
-- ==============================================================================

create extension if not exists pgcrypto;  -- gen_random_uuid()

-- 1. Tabela principal (nomes/tipos/defaults da spec 2026-11-26, com o fuso corrigido)
create table if not exists public.homenagens (
    id                  uuid primary key default gen_random_uuid(),
    nome_falecido       text not null,
    data_nascimento     text,
    data_falecimento    text,
    cidade_cerimonia    text,
    local_cerimonia     text,
    horario_cerimonia   text,
    mensagem_homenagem  text,
    audio_url           text,
    artes               jsonb default '{}'::jsonb,
    status              text default 'concluido',
    created_at          timestamp with time zone not null default now()
);

-- 2. Índices da spec
create index if not exists idx_homenagens_created_at on public.homenagens (created_at desc);
create index if not exists idx_homenagens_nome       on public.homenagens (nome_falecido);

-- 3. RLS habilitada
alter table public.homenagens enable row level security;

-- 4. Privilégios: zera tudo para os papéis públicos e devolve só SELECT/INSERT
revoke all on public.homenagens from public, anon, authenticated;
revoke all on public.homenagens from anon, authenticated;  -- idempotência explícita
grant usage on schema public to anon, authenticated;
grant select, insert on public.homenagens to anon, authenticated;
revoke update, delete, truncate, references, trigger on public.homenagens from anon, authenticated;

-- 5. service_role: único com escrita total (UPDATE/DELETE)
grant all on public.homenagens to service_role;

-- 6. Policies: só SELECT e INSERT públicos; SEM policy de UPDATE/DELETE
drop policy if exists "Leitura pública de homenagens"  on public.homenagens;
drop policy if exists "Inserção pública de homenagens" on public.homenagens;
drop policy if exists "Exclusão pública de homenagens" on public.homenagens;
drop policy if exists homenagens_select_publico on public.homenagens;
drop policy if exists homenagens_insert_publico on public.homenagens;

create policy homenagens_select_publico
    on public.homenagens
    for select
    to anon, authenticated
    using (true);

create policy homenagens_insert_publico
    on public.homenagens
    for insert
    to anon, authenticated
    with check (true);
