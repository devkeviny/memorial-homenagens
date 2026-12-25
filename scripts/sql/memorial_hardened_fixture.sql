-- ==============================================================================
-- FIXTURE 2: estado REAL do projeto em 2026-12-25 (main 9e2c9eb, PR #7)
-- `public.homenagens` com as 12 colunas, 2 policies (select/insert públicos),
-- grants anon/authenticated só SELECT+INSERT. Usado por
-- scripts/verify_supabase_migration_hardened.sh para provar que a migração R3
-- também funciona — e derruba as policies novas — neste estado.
-- ==============================================================================
create extension if not exists pgcrypto;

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
create index if not exists idx_homenagens_created_at on public.homenagens (created_at desc);
create index if not exists idx_homenagens_nome       on public.homenagens (nome_falecido);

alter table public.homenagens enable row level security;
revoke all on public.homenagens from public, anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select, insert on public.homenagens to anon, authenticated;
revoke update, delete, truncate, references, trigger on public.homenagens from anon, authenticated;
grant all on public.homenagens to service_role;

create policy homenagens_select_publico on public.homenagens for select to anon, authenticated using (true);
create policy homenagens_insert_publico on public.homenagens for insert to anon, authenticated with check (true);

insert into public.homenagens (id, nome_falecido, data_falecimento, cidade_cerimonia,
                               mensagem_homenagem, artes, status, created_at)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Cidália Nunes', '2026-12-10', 'Guarulhos',
   'Partiu em paz.', '{"feed_3x4":"artifact://artes/cidalia-feed.png"}'::jsonb,
   'concluido', timestamptz '2026-12-18 14:00:00+00'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Raimundo Alves', null, 'Limeira',
   null, null, 'rascunho', timestamptz '2026-12-19 09:00:00+00');
