-- ==============================================================================
-- MIGRAÇÃO R3 — public.homenagens (legado 2026-11-26) -> public.memorial_homenagens
-- Projeto: devkeviny/memorial-homenagens · branch bot/hermes-mem005-r3
-- Data: 2026-12-24 (Security) — NÃO APLICAR EM PRODUÇÃO SEM ORDEM DO KEVINNY.
-- ==============================================================================
-- CONTEXTO
--   O schema herdado tinha UMA tabela: `public.homenagens` (sem sessão, sem dono,
--   com policies públicas de SELECT/INSERT/DELETE para `anon`). O R3 substitui
--   isso por `memorial_sessions` + `memorial_messages` + `memorial_homenagens`,
--   com posse por sessão. Logo: NÃO é drop-in — exige esta migração dos dados.
--
-- O QUE ESTA MIGRAÇÃO FAZ (idempotente, sem apagar nada)
--   1. Cria `public.memorial_migracao_quarentena` (só service_role) e registra
--      ali toda linha legada que NÃO cabe nas constraints R3 (nada é truncado).
--   2. Cria uma sessão `legado-<uuid-sem-hifens>` por linha legada, com
--      `token_sha256` de um token aleatório DESCARTADO (ninguém consegue reivindicar
--      a posse: o token não é guardado em lugar nenhum, só o hash).
--   3. Copia as linhas válidas para `memorial_homenagens` preservando `id`,
--      `created_at` e todos os campos; `status` fora de ('rascunho','concluido')
--      é normalizado para 'concluido'; `expires_at = created_at + retention_days`.
--   4. Revoga `anon`/`authenticated` da tabela legada, derruba as 3 policies
--      públicas e renomeia a tabela para `homenagens_legado_20261126` (RLS ON,
--      sem policy, sem grant — arquivo morto consultável só por service_role).
--   5. NÃO roda `memorial_purge_expired()`: com retention_days=7 as linhas antigas
--      ficariam expiradas e seriam apagadas. A decisão 7 x 90 dias
--      (public.memorial_config) vem ANTES da primeira purga.
--
-- PRÉ-REQUISITO: `specs/004-supabase-schema.sql` já aplicado.
-- COMO RODAR: psql -v ON_ERROR_STOP=1 -f specs/005-memorial-ptbr/migration-r3-legado.sql
-- ==============================================================================

create table if not exists public.memorial_migracao_quarentena (
    id          uuid primary key,
    motivo      text not null,
    payload     jsonb not null,
    detectado_em timestamptz not null default now()
);
revoke all on public.memorial_migracao_quarentena from public, anon, authenticated;
grant select on public.memorial_migracao_quarentena to service_role;
alter table public.memorial_migracao_quarentena enable row level security;
alter table public.memorial_migracao_quarentena force  row level security;

do $$
declare
    v_total      bigint := 0;
    v_migradas   bigint := 0;
    v_quarentena bigint := 0;
    v_sessoes    bigint := 0;
    v_legado     regclass := to_regclass('public.homenagens');
begin
    if v_legado is null then
        raise notice 'MIGRACAO|nada_a_fazer|public.homenagens ausente (já migrada ou renomeada)';
        return;
    end if;

    execute 'select count(*) from public.homenagens' into v_total;

    -- 1. Quarentena: linhas que violariam as constraints R3 (nada é truncado) ----
    execute $q$
        insert into public.memorial_migracao_quarentena (id, motivo, payload)
        select h.id,
               case
                   when h.nome_falecido is null or char_length(h.nome_falecido) not between 1 and 200
                       then 'nome_falecido_invalido'
                   when octet_length(coalesce(h.artes, '{}'::jsonb)::text) > 32768
                       then 'artes_excede_32k'
                   when char_length(coalesce(h.mensagem_homenagem, '')) > 4000
                       then 'mensagem_excede_4000'
                   when h.data_nascimento is not null and char_length(h.data_nascimento) > 32 then 'data_nascimento_longa'
                   when h.data_falecimento is not null and char_length(h.data_falecimento) > 32 then 'data_falecimento_longa'
                   when h.cidade_cerimonia is not null and char_length(h.cidade_cerimonia) > 200 then 'cidade_longa'
                   when h.local_cerimonia is not null and char_length(h.local_cerimonia) > 200 then 'local_longo'
                   when h.horario_cerimonia is not null and char_length(h.horario_cerimonia) > 64 then 'horario_longo'
                   when h.audio_url is not null and char_length(h.audio_url) > 512 then 'audio_url_longa'
                   when h.created_at is null then 'created_at_nulo'
               end as motivo,
               to_jsonb(h) as payload
          from public.homenagens h
         where h.nome_falecido is null
            or char_length(h.nome_falecido) not between 1 and 200
            or octet_length(coalesce(h.artes, '{}'::jsonb)::text) > 32768
            or char_length(coalesce(h.mensagem_homenagem, '')) > 4000
            or (h.data_nascimento is not null and char_length(h.data_nascimento) > 32)
            or (h.data_falecimento is not null and char_length(h.data_falecimento) > 32)
            or (h.cidade_cerimonia is not null and char_length(h.cidade_cerimonia) > 200)
            or (h.local_cerimonia is not null and char_length(h.local_cerimonia) > 200)
            or (h.horario_cerimonia is not null and char_length(h.horario_cerimonia) > 64)
            or (h.audio_url is not null and char_length(h.audio_url) > 512)
            or h.created_at is null
        on conflict (id) do nothing
    $q$;
    execute 'select count(*) from public.memorial_migracao_quarentena' into v_quarentena;

    -- 2. Sessões legadas (token aleatório descartado; só o hash é guardado) -------
    execute $q$
        insert into public.memorial_sessions
            (session_id, token_sha256, status, data_version, card_data, created_at, updated_at, expires_at)
        select 'legado-' || replace(h.id::text, '-', ''),
               encode(digest(encode(gen_random_bytes(32), 'hex'), 'sha256'), 'hex'),
               'done',
               0,
               jsonb_build_object('legado', true),
               h.created_at,
               h.created_at,
               h.created_at + public.memorial_retention_interval()
          from public.homenagens h
         where not exists (
                select 1 from public.memorial_migracao_quarentena q where q.id = h.id)
        on conflict (session_id) do nothing
    $q$;
    execute 'select count(*) from public.memorial_sessions where session_id like ''legado-%''' into v_sessoes;

    -- 3. Cópia das linhas válidas (preserva id, created_at e todos os campos) -----
    execute $q$
        insert into public.memorial_homenagens
            (id, session_id, nome_falecido, data_nascimento, data_falecimento,
             cidade_cerimonia, local_cerimonia, horario_cerimonia, mensagem_homenagem,
             audio_url, artes, status, created_at, expires_at)
        select h.id,
               'legado-' || replace(h.id::text, '-', ''),
               h.nome_falecido,
               h.data_nascimento,
               h.data_falecimento,
               h.cidade_cerimonia,
               h.local_cerimonia,
               h.horario_cerimonia,
               h.mensagem_homenagem,
               h.audio_url,
               coalesce(h.artes, '{}'::jsonb),
               case when h.status in ('rascunho','concluido') then h.status else 'concluido' end,
               h.created_at,
               h.created_at + public.memorial_retention_interval()
          from public.homenagens h
         where not exists (
                select 1 from public.memorial_migracao_quarentena q where q.id = h.id)
        on conflict (id) do nothing
    $q$;
    execute 'select count(*) from public.memorial_homenagens' into v_migradas;

    -- 4. Fechar o legado: derrubar policies públicas, revogar tudo e renomear -----
    -- Nomes de 2026-11-26 E os nomes endurecidos criados em 2026-12-25 (@platform):
    -- sem derrubar `homenagens_insert_publico` a policy de INSERT público sobreviveria
    -- ao rename e continuaria valendo na tabela de arquivo.
    execute 'drop policy if exists "Leitura pública de homenagens" on public.homenagens';
    execute 'drop policy if exists "Inserção pública de homenagens" on public.homenagens';
    execute 'drop policy if exists "Exclusão pública de homenagens" on public.homenagens';
    execute 'drop policy if exists homenagens_select_publico on public.homenagens';
    execute 'drop policy if exists homenagens_insert_publico on public.homenagens';
    execute 'revoke all on public.homenagens from public, anon, authenticated';
    execute 'grant select on public.homenagens to service_role';
    execute 'alter table public.homenagens enable row level security';
    execute 'alter table public.homenagens force  row level security';
    if to_regclass('public.homenagens_legado_20261126') is null then
        execute 'alter table public.homenagens rename to homenagens_legado_20261126';
    end if;

    raise notice 'MIGRACAO|total_legado=%|migradas=%|quarentena=%|sessoes_legado=%',
        v_total, v_migradas, v_quarentena, v_sessoes;
end;
$$;
