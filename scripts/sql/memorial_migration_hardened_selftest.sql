-- ==============================================================================
-- SELFTEST: migração R3 partindo do estado HARDENED de 2026-12-25
-- (2 policies select/insert públicas, 12 colunas, 2 linhas)
-- ==============================================================================
do $$
declare n integer; r record;
begin
    select count(*) into n from public.memorial_homenagens;
    if n <> 2 then raise exception 'FAIL migradas: % (esperado 2)', n; end if;
    select count(*) into n from public.memorial_migracao_quarentena;
    if n <> 0 then raise exception 'FAIL quarentena: % (esperado 0)', n; end if;
    raise notice 'TESTE|migracao_do_hardened_2_linhas|PASS';

    if to_regclass('public.homenagens') is not null then
        raise exception 'FAIL rename: public.homenagens ainda existe';
    end if;
    if to_regclass('public.homenagens_legado_20261126') is null then
        raise exception 'FAIL rename: tabela de arquivo ausente';
    end if;
    -- as DUAS policies novas (homenagens_select_publico / homenagens_insert_publico)
    -- têm de ter sido derrubadas
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename like 'homenagens%';
    if n <> 0 then
        raise exception 'FAIL policies_hardened: % policies sobraram no legado', n;
    end if;
    select count(*) into n from pg_policies
     where schemaname = 'public' and policyname in ('homenagens_select_publico','homenagens_insert_publico');
    if n <> 0 then
        raise exception 'FAIL policies_nomeadas: % ainda existem', n;
    end if;
    raise notice 'TESTE|policies_do_hardened_derrubadas|PASS';

    select count(*) into n from information_schema.role_table_grants
     where table_schema='public' and table_name like 'homenagens_legado%'
       and grantee in ('anon','authenticated','PUBLIC');
    if n <> 0 then raise exception 'FAIL grants_legado: % grants públicos', n; end if;
    raise notice 'TESTE|legado_sem_grant_publico|PASS';

    select count(*) into n from public.memorial_homenagens
     where id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    if n <> 2 then raise exception 'FAIL ids: % de 2 preservados', n; end if;
    select status into r from public.memorial_homenagens where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    if r.status <> 'rascunho' then raise exception 'FAIL status_rascunho: %', r.status; end if;
    raise notice 'TESTE|ids_e_status_preservados|PASS';

    execute 'set local role anon';
    begin
        perform 1 from public.memorial_homenagens;
        raise exception 'FAIL anon_select_novo';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.homenagens_legado_20261126;
        raise exception 'FAIL anon_select_legado';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into public.homenagens_legado_20261126 (nome_falecido) values ('inject');
        raise exception 'FAIL anon_insert_legado';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';
    raise notice 'TESTE|anon_bloqueado_nos_dois_lados|PASS';
    raise notice 'TODOS_OS_TESTES_MIGRACAO_HARDENED_PASSARAM';
end;
$$;
