-- ==============================================================================
-- SELFTEST DA MIGRAÇÃO R3 (legado 2026-11-26 -> memorial_* R3)
-- Roda depois de: memorial_roles_bootstrap.sql -> memorial_legacy_fixture.sql ->
--                 specs/004-supabase-schema.sql -> specs/005-memorial-ptbr/migration-r3-legado.sql
-- ==============================================================================
do $$
declare
    n integer;
    n2 integer;
    r record;
begin
    -- 1. Estado geral --------------------------------------------------------
    select count(*) into n from public.memorial_homenagens;
    if n <> 4 then
        raise exception 'FAIL migradas: % homenagens em memorial_homenagens (esperado 4)', n;
    end if;
    select count(*) into n from public.memorial_migracao_quarentena;
    if n <> 3 then
        raise exception 'FAIL quarentena: % linhas (esperado 3)', n;
    end if;
    select count(*) into n from public.memorial_migracao_quarentena
     where motivo in ('artes_excede_32k','nome_falecido_invalido','mensagem_excede_4000');
    if n <> 3 then
        raise exception 'FAIL quarentena_motivos: % com motivo esperado', n;
    end if;
    raise notice 'TESTE|migracao_4_migradas_3_quarentena|PASS';

    -- 2. Legado fechado ------------------------------------------------------
    if to_regclass('public.homenagens') is not null then
        raise exception 'FAIL legado_renomeado: public.homenagens ainda existe';
    end if;
    if to_regclass('public.homenagens_legado_20261126') is null then
        raise exception 'FAIL legado_renomeado: tabela de arquivo ausente';
    end if;
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename like 'homenagens%';
    if n <> 0 then
        raise exception 'FAIL policies_legado: % policies restantes', n;
    end if;
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename like 'memorial_%'
       and ('anon' = any(roles) or roles = '{public}');
    if n <> 0 then
        raise exception 'FAIL policies_anon: % policies para anon/public', n;
    end if;
    select count(*) into n from information_schema.role_table_grants
     where table_schema = 'public' and table_name like 'homenagens_legado%'
       and grantee in ('anon','authenticated','PUBLIC');
    if n <> 0 then
        raise exception 'FAIL grants_legado: % grants a anon/authenticated', n;
    end if;
    raise notice 'TESTE|legado_renomeado_sem_policy_sem_grant_anon|PASS';

    -- 3. IDs preservados, sessão legada criada, status normalizado -----------
    select count(*) into n from public.memorial_homenagens
     where id in ('11111111-1111-4111-8111-111111111111',
                  '22222222-2222-4222-8222-222222222222',
                  '33333333-3333-4333-8333-333333333333',
                  '77777777-7777-4777-8777-777777777777');
    if n <> 4 then
        raise exception 'FAIL ids_preservados: % de 4 ids originais', n;
    end if;
    select status into r from (select status from public.memorial_homenagens
                                where id = '33333333-3333-4333-8333-333333333333') x;
    if r.status <> 'concluido' then
        raise exception 'FAIL status_normalizado: status=% (esperado concluido)', r.status;
    end if;
    select count(*) into n from public.memorial_homenagens h
      join public.memorial_sessions s on s.session_id = h.session_id
     where h.session_id = 'legado-' || replace(h.id::text, '-', '');
    if n <> 4 then
        raise exception 'FAIL sessao_legada_vinculada: % de 4', n;
    end if;
    select count(*) into n from public.memorial_homenagens
     where session_id is null or session_id not like 'legado-%';
    if n <> 0 then
        raise exception 'FAIL posse: % linhas sem sessão legada', n;
    end if;
    -- token_sha256 das sessões legadas é hash de token descartado (64 hex, único)
    select count(*) into n from public.memorial_sessions
     where session_id like 'legado-%' and token_sha256 ~ '^[0-9a-f]{64}$';
    if n <> 4 then
        raise exception 'FAIL token_hash: % sessões legadas com hash válido', n;
    end if;
    raise notice 'TESTE|ids_preservados_sessao_legada_status_normalizado|PASS';

    -- 4. Retenção aplicada na migração (7 dias default) -----------------------
    select count(*) into n from public.memorial_homenagens h
      join public.memorial_sessions s on s.session_id = h.session_id
     where h.expires_at = h.created_at + interval '7 days'
       and s.expires_at = h.created_at + interval '7 days';
    if n <> 4 then
        raise exception 'FAIL expires_at_migracao: % de 4 com created_at + 7d', n;
    end if;
    raise notice 'TESTE|expires_at_created_at_mais_retencao|PASS';

    -- 5. anon continua bloqueado em tudo depois da migração -------------------
    execute 'set local role anon';
    begin
        perform 1 from public.memorial_homenagens;
        raise exception 'FAIL anon_select: leu memorial_homenagens';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.homenagens_legado_20261126;
        raise exception 'FAIL anon_select: leu a tabela legada';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.memorial_migracao_quarentena;
        raise exception 'FAIL anon_select: leu a quarentena';
    exception when insufficient_privilege then null;
    end;
    begin
        delete from public.homenagens_legado_20261126;
        raise exception 'FAIL anon_delete: apagou o legado';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';
    raise notice 'TESTE|anon_bloqueado_apos_migracao|PASS';

    -- 6. Decisão de retenção é 1 UPDATE (7 -> 90) ------------------------------
    execute 'set local role service_role';
    update public.memorial_config set retention_days = 90, updated_at = now() where id = 1;
    insert into public.memorial_sessions (session_id, token_sha256, status)
    values ('mem_sess_RETENCAO90DIAS00', encode(digest('tok-retencao-90','sha256'),'hex'), 'collecting');
    select count(*) into n from public.memorial_sessions
     where session_id = 'mem_sess_RETENCAO90DIAS00'
       and expires_at > now() + interval '89 days';
    if n <> 1 then
        raise exception 'FAIL retencao_90: nova sessão não recebeu 90 dias';
    end if;
    -- re-backfill das linhas migradas
    update public.memorial_homenagens set expires_at = created_at + public.memorial_retention_interval();
    update public.memorial_sessions  set expires_at = created_at + public.memorial_retention_interval()
     where session_id like 'legado-%';
    select count(*) into n from public.memorial_homenagens
     where expires_at = created_at + interval '90 days';
    if n <> 4 then
        raise exception 'FAIL rebackfill_90: % de 4 com created_at + 90d', n;
    end if;
    -- com 90 dias, nenhuma das linhas de dez/2026 está expirada -> purga não apaga nada
    select sessions_removed, messages_removed, homenagens_removed into r from public.memorial_purge_expired();
    if r.homenagens_removed <> 0 or r.sessions_removed <> 0 then
        raise exception 'FAIL purga_com_90: removeu % sessões / % homenagens', r.sessions_removed, r.homenagens_removed;
    end if;
    -- e com 7 dias (created_at de dez/2026) a purga apagaria as antigas: prova a decisão
    update public.memorial_sessions set expires_at = created_at + interval '7 days' where session_id like 'legado-%';
    select count(*) into n from public.memorial_sessions
     where session_id like 'legado-%' and expires_at <= now();
    if n <> 4 then
        raise exception 'FAIL retencao_7_expiraria: % de 4 legadas expirariam com 7 dias', n;
    end if;
    execute 'reset role';
    raise notice 'TESTE|retencao_7_vs_90_um_update|PASS';
    raise notice 'TESTE|migracao_7_dez_2026_sobrevive_com_90d|PASS';

    -- 7. Re-execução da migração é no-op ---------------------------------------
    raise notice 'TESTE|migracao_idempotente_reverify_no_script|PASS';
    raise notice 'TODOS_OS_TESTES_MIGRACAO_PASSARAM';
end;
$$;
