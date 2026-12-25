-- ==============================================================================
-- SCHEMA SUPABASE: MEMORIAL DE HOMENAGENS — R3 (sessão + posse por Bearer)
-- Projeto: devkeviny/memorial-homenagens
-- Revisão: 2026-12-24 (Security) — SUBSTITUI a versão pública de 2026-11-26.
-- ==============================================================================
-- POR QUÊ FOI REESCRITO (specs/005-memorial-ptbr/R3-RECONCILIACAO.md §1:
--   "O SQL de specs/004-supabase-schema.sql NAO deve ser aplicado: as policies de
--    leitura, insercao e exclusao publicas (USING (true)) contradizem R3.")
-- A versão anterior concedia a `anon`: SELECT true, INSERT true e DELETE true —
-- qualquer visitante anônimo com a chave publicável apagava a tabela inteira.
--
-- MODELO DE ACESSO (três camadas, todas verificadas pelo harness
-- scripts/verify_supabase_rls.sh):
--   1. `anon`            -> ZERO privilégio (REVOKE ALL, sem policy). Nenhum acesso.
--   2. `authenticated`   -> só a própria sessão: RLS compara o claim
--                           `memorial_token` do JWT com `token_sha256` da sessão.
--                           Sem claim / token errado => 0 linhas (fail-closed).
--   3. `service_role`    -> backend `memorial-api` (BYPASSRLS). Único caminho de
--                           escrita de produção. NUNCA vai ao bundle do cliente.
--
-- A borda pública (navegador) é o `memorial-api` (Bearer de sessão opaco, ver
-- specs/005-memorial-ptbr/plan.md §3) — o frontend não fala com o PostgREST.
-- Retenção: configurável em public.memorial_config.retention_days (default 7 — R3 §1; a
-- decisão 7 x 90 dias é 1 UPDATE), aplicada em `expires_at` + `memorial_purge_expired()`.
-- ==============================================================================

create extension if not exists pgcrypto;  -- digest()/gen_random_uuid() em Supabase

-- ------------------------------------------------------------------------------
-- 0. Retenção configurável — a decisão "7 dias (Fase 5/R3) x 90 dias intencionados"
--    é 1 UPDATE, não DDL:  update public.memorial_config set retention_days = 90 where id = 1;
--    (linhas já existentes não mudam sozinhas: re-backfill com
--     update ... set expires_at = created_at + public.memorial_retention_interval();)
-- ------------------------------------------------------------------------------
create table if not exists public.memorial_config (
    id              smallint primary key default 1 check (id = 1),
    retention_days  integer not null default 7 check (retention_days between 1 and 3650),
    updated_at      timestamptz not null default now()
);
insert into public.memorial_config (id, retention_days) values (1, 7)
    on conflict (id) do nothing;

create or replace function public.memorial_retention_interval()
returns interval
language sql
stable
security definer          -- lê a config mesmo para quem só pode inserir na própria sessão
set search_path = pg_catalog, public
as $$
    select make_interval(days => coalesce(
        (select retention_days from public.memorial_config where id = 1), 7));
$$;

revoke all on public.memorial_config from public, anon, authenticated;
revoke all on function public.memorial_retention_interval() from public, anon;
grant select, update on public.memorial_config to service_role;
grant execute on function public.memorial_retention_interval() to service_role, authenticated;
alter table public.memorial_config enable row level security;
alter table public.memorial_config force  row level security;

-- ------------------------------------------------------------------------------
-- 1. Sessão de atendimento (dona de todo dado do visitante)
-- ------------------------------------------------------------------------------
create table if not exists public.memorial_sessions (
    session_id          text primary key
                        check (session_id ~ '^[A-Za-z0-9_-]{16,64}$'),
    token_sha256        text not null unique          -- hex(sha256(token)); token nunca em claro
                        check (token_sha256 ~ '^[0-9a-f]{64}$'),
    status              text not null default 'collecting'
                        check (status in ('collecting','awaiting_confirmation','confirmed','generating','done')),
    data_version        integer not null default 0 check (data_version >= 0),
    card_data           jsonb not null default '{}'::jsonb
                        check (octet_length(card_data::text) <= 16384),   -- teto do payload da API
    gateway_session_id  text,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    expires_at          timestamptz not null default now() + public.memorial_retention_interval()
);
create index if not exists idx_memorial_sessions_expires_at on public.memorial_sessions (expires_at);

-- ------------------------------------------------------------------------------
-- 2. Mensagens do atendimento (histórico da conversa, por sessão)
-- ------------------------------------------------------------------------------
create table if not exists public.memorial_messages (
    id          bigint generated always as identity primary key,
    session_id  text not null references public.memorial_sessions (session_id) on delete cascade,
    role        text not null check (role in ('user','assistant')),
    content     text not null check (char_length(content) between 1 and 8000),
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null default now() + public.memorial_retention_interval()
);
create index if not exists idx_memorial_messages_session_created
    on public.memorial_messages (session_id, created_at);
create index if not exists idx_memorial_messages_expires_at on public.memorial_messages (expires_at);

-- ------------------------------------------------------------------------------
-- 3. Homenagens (card concluído) — mesma chave de posse: session_id
--    NOTA: `artes` guarda referências (URL/caminho canônico do artefato), nunca
--    data: URL base64 — o teto abaixo impede que a tabela vire depósito de mídia.
-- ------------------------------------------------------------------------------
create table if not exists public.memorial_homenagens (
    id                  uuid primary key default gen_random_uuid(),
    session_id          text not null references public.memorial_sessions (session_id) on delete cascade,
    nome_falecido       text not null check (char_length(nome_falecido) between 1 and 200),
    data_nascimento     text check (char_length(data_nascimento) <= 32),
    data_falecimento    text check (char_length(data_falecimento) <= 32),
    cidade_cerimonia    text check (char_length(cidade_cerimonia) <= 200),
    local_cerimonia     text check (char_length(local_cerimonia) <= 200),
    horario_cerimonia   text check (char_length(horario_cerimonia) <= 64),
    mensagem_homenagem  text check (char_length(mensagem_homenagem) <= 4000),
    audio_url           text check (char_length(audio_url) <= 512),
    artes               jsonb not null default '{}'::jsonb
                        check (octet_length(artes::text) <= 32768),
    status              text not null default 'rascunho'
                        check (status in ('rascunho','concluido')),
    created_at          timestamptz not null default now(),
    expires_at          timestamptz not null default now() + public.memorial_retention_interval()
);
create index if not exists idx_memorial_homenagens_session_created
    on public.memorial_homenagens (session_id, created_at desc);
create index if not exists idx_memorial_homenagens_expires_at on public.memorial_homenagens (expires_at);

-- ------------------------------------------------------------------------------
-- 4. updated_at automático (sessão)
-- ------------------------------------------------------------------------------
create or replace function public.memorial_touch_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_memorial_sessions_touch on public.memorial_sessions;
create trigger trg_memorial_sessions_touch
    before update on public.memorial_sessions
    for each row execute function public.memorial_touch_updated_at();

-- ------------------------------------------------------------------------------
-- 5. RLS: ligar + FORÇAR em todas as tabelas; ZERO policy para `anon`
-- ------------------------------------------------------------------------------
alter table public.memorial_sessions   enable row level security;
alter table public.memorial_sessions   force  row level security;
alter table public.memorial_messages   enable row level security;
alter table public.memorial_messages   force  row level security;
alter table public.memorial_homenagens enable row level security;
alter table public.memorial_homenagens force  row level security;

-- ------------------------------------------------------------------------------
-- 6. Privilégios: anon revogado; authenticated só com as policies; service_role total
-- ------------------------------------------------------------------------------
revoke all on public.memorial_sessions   from public, anon, authenticated;
revoke all on public.memorial_messages   from public, anon, authenticated;
revoke all on public.memorial_homenagens from public, anon, authenticated;

-- `anon` NUNCA recebe nada: nenhum SELECT, nenhum INSERT, nenhum DELETE.
revoke all on public.memorial_sessions   from anon;
revoke all on public.memorial_messages   from anon;
revoke all on public.memorial_homenagens from anon;

-- `authenticated`: apenas o necessário, sempre filtrado por RLS (claim memorial_token).
grant select, insert, update, delete on public.memorial_sessions   to authenticated;
grant select, insert, update, delete on public.memorial_messages   to authenticated;
grant select, insert, update, delete on public.memorial_homenagens to authenticated;
grant usage, select on sequence public.memorial_messages_id_seq     to authenticated;

-- `service_role`: backend memorial-api (única borda de escrita em produção).
grant all on public.memorial_sessions   to service_role;
grant all on public.memorial_messages   to service_role;
grant all on public.memorial_homenagens to service_role;
grant usage, select on sequence public.memorial_messages_id_seq to service_role;

-- ------------------------------------------------------------------------------
-- 7. Policies por sessão (camada `authenticated`)
--    Posse = sha256(claim `memorial_token`) == token_sha256 da sessão.
--    Sem claim ou token desconhecido => a expressão é NULL => nada é visível/gravável.
-- ------------------------------------------------------------------------------
drop policy if exists memorial_sessions_own_session on public.memorial_sessions;
create policy memorial_sessions_own_session
    on public.memorial_sessions
    for all
    to authenticated
    using (
        token_sha256 = encode(
            digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
            'hex')
    )
    with check (
        token_sha256 = encode(
            digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
            'hex')
    );

drop policy if exists memorial_messages_own_session on public.memorial_messages;
create policy memorial_messages_own_session
    on public.memorial_messages
    for all
    to authenticated
    using (
        exists (
            select 1 from public.memorial_sessions s
            where s.session_id = memorial_messages.session_id
              and s.token_sha256 = encode(
                    digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
                    'hex')
        )
    )
    with check (
        exists (
            select 1 from public.memorial_sessions s
            where s.session_id = memorial_messages.session_id
              and s.token_sha256 = encode(
                    digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
                    'hex')
        )
    );

drop policy if exists memorial_homenagens_own_session on public.memorial_homenagens;
create policy memorial_homenagens_own_session
    on public.memorial_homenagens
    for all
    to authenticated
    using (
        exists (
            select 1 from public.memorial_sessions s
            where s.session_id = memorial_homenagens.session_id
              and s.token_sha256 = encode(
                    digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
                    'hex')
        )
    )
    with check (
        exists (
            select 1 from public.memorial_sessions s
            where s.session_id = memorial_homenagens.session_id
              and s.token_sha256 = encode(
                    digest(coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'memorial_token', ''), 'sha256'),
                    'hex')
        )
    );

-- ------------------------------------------------------------------------------
-- 8. Retenção de 7 dias (R3 §1) — purga de expirados, só pelo backend
-- ------------------------------------------------------------------------------
create or replace function public.memorial_purge_expired()
returns table (sessions_removed bigint, messages_removed bigint, homenagens_removed bigint)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
    v_s bigint;
    v_m bigint;
    v_h bigint;
begin
    -- Filhos de sessão expirada contam como expirados (posse é da sessão).
    delete from public.memorial_messages
     where expires_at <= now()
        or session_id in (select session_id from public.memorial_sessions where expires_at <= now());
    get diagnostics v_m = row_count;
    delete from public.memorial_homenagens
     where expires_at <= now()
        or session_id in (select session_id from public.memorial_sessions where expires_at <= now());
    get diagnostics v_h = row_count;
    delete from public.memorial_sessions where expires_at <= now();
    get diagnostics v_s = row_count;
    return query select v_s, v_m, v_h;
end;
$$;

revoke all on function public.memorial_purge_expired() from public, anon, authenticated;
grant execute on function public.memorial_purge_expired() to service_role;
revoke all on function public.memorial_touch_updated_at() from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 9. Operação (fora do DDL; aplicar conforme decisão de infra)
--    - pg_cron:  select cron.schedule('memorial-purge', '17 * * * *',
--                  $$select * from public.memorial_purge_expired()$$);
--    - Backups: restore deve rodar `select public.memorial_purge_expired();`
--      antes de reabrir o tráfego (restore não ressuscita expirado — R3 §1).
--    - A chave `service_role` vive só no `memorial-api`; `sb_publishable_` (anon)
--      não é usada por nenhum cliente do memorial (R3 §1: supabase.ts é legado).
-- ------------------------------------------------------------------------------
