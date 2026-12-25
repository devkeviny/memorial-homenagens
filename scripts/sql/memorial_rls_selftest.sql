-- ==============================================================================
-- SELFTEST RLS — memorial 005 R3 (specs/004-supabase-schema.sql)
-- Roda em Postgres 16 descartável (scripts/verify_supabase_rls.sh).
-- Reproduz os papéis do Supabase: anon, authenticated, service_role (BYPASSRLS).
-- Falha = exceção; sucesso imprime uma linha TESTE|PASS por verificação.
-- ==============================================================================

-- Papéis Supabase (no projeto real já existem) --------------------------------
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        create role service_role nologin bypassrls;
    end if;
end;
$$;

-- Em Supabase, anon/authenticated têm USAGE no schema public por padrão.
grant usage on schema public to anon, authenticated, service_role;

do $$
declare
    tok_a constant text := 'tok-sessao-A-0123456789abcdef';
    tok_b constant text := 'tok-sessao-B-fedcba9876543210';
    hash_a text := encode(digest('tok-sessao-A-0123456789abcdef', 'sha256'), 'hex');
    hash_b text := encode(digest('tok-sessao-B-fedcba9876543210', 'sha256'), 'hex');
    n integer;
    n_roles integer;
    r record;
begin
    -- ---------------------------------------------------------------------
    -- 0. Estrutura: RLS ligada e forçada; nenhuma policy para anon
    -- ---------------------------------------------------------------------
    select count(*) into n from pg_tables
     where schemaname = 'public'
       and tablename in ('memorial_sessions','memorial_messages','memorial_homenagens')
       and rowsecurity;
    if n <> 3 then
        raise exception 'FAIL rls_habilitada: % de 3 tabelas com RLS', n;
    end if;
    raise notice 'TESTE|rls_habilitada_3_tabelas|PASS';

    select count(*) into n from pg_class c
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public'
       and c.relname in ('memorial_sessions','memorial_messages','memorial_homenagens')
       and c.relforcerowsecurity;
    if n <> 3 then
        raise exception 'FAIL rls_forcada: % de 3', n;
    end if;
    raise notice 'TESTE|rls_forcada_3_tabelas|PASS';

    select count(*) into n from pg_policies
     where schemaname = 'public'
       and tablename like 'memorial_%'
       and ('anon' = any(roles) or roles = '{public}');
    if n <> 0 then
        raise exception 'FAIL policy_para_anon: % policies concedem a anon/public', n;
    end if;
    raise notice 'TESTE|zero_policy_para_anon|PASS';

    select count(*) into n from information_schema.role_table_grants
     where table_schema = 'public'
       and table_name like 'memorial_%'
       and grantee in ('anon','PUBLIC');
    if n <> 0 then
        raise exception 'FAIL grants_anon: % grants a anon/PUBLIC', n;
    end if;
    raise notice 'TESTE|zero_grants_para_anon|PASS';

    -- ---------------------------------------------------------------------
    -- 1. Seed como service_role (backend memorial-api) — caminho de escrita
    -- ---------------------------------------------------------------------
    execute 'set local role service_role';
    insert into public.memorial_sessions (session_id, token_sha256, status, card_data)
    values ('mem_sess_AAAAAAAAAAAAAAAA', hash_a, 'collecting', '{"nome":"A"}'::jsonb),
           ('mem_sess_BBBBBBBBBBBBBBBB', hash_b, 'done', '{"nome":"B"}'::jsonb);

    insert into public.memorial_messages (session_id, role, content)
    values ('mem_sess_AAAAAAAAAAAAAAAA', 'user', 'mensagem da sessao A'),
           ('mem_sess_BBBBBBBBBBBBBBBB', 'user', 'mensagem da sessao B');

    insert into public.memorial_homenagens (session_id, nome_falecido, artes)
    values ('mem_sess_AAAAAAAAAAAAAAAA', 'Fulano de Tal A', '{"feed":"artifact://a"}'::jsonb),
           ('mem_sess_BBBBBBBBBBBBBBBB', 'Beltrana de Tal B', '{"feed":"artifact://b"}'::jsonb);
    execute 'reset role';
    raise notice 'TESTE|seed_service_role|PASS';

    -- ---------------------------------------------------------------------
    -- 2. anon: SELECT/INSERT/UPDATE/DELETE devem falhar (permission denied)
    -- ---------------------------------------------------------------------
    execute 'set local role anon';
    begin
        perform 1 from public.memorial_sessions;
        raise exception 'FAIL anon_select: conseguiu ler memorial_sessions';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.memorial_messages;
        raise exception 'FAIL anon_select: conseguiu ler memorial_messages';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.memorial_homenagens;
        raise exception 'FAIL anon_select: conseguiu ler memorial_homenagens';
    exception when insufficient_privilege then null;
    end;
    raise notice 'TESTE|anon_select_bloqueado|PASS';

    begin
        insert into public.memorial_sessions (session_id, token_sha256)
        values ('mem_sess_ANONANONANONANON', hash_a);
        raise exception 'FAIL anon_insert: inseriu sessão como anon';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into public.memorial_messages (session_id, role, content)
        values ('mem_sess_AAAAAAAAAAAAAAAA', 'user', 'inject');
        raise exception 'FAIL anon_insert: inseriu mensagem como anon';
    exception when insufficient_privilege then null;
    end;
    raise notice 'TESTE|anon_insert_bloqueado|PASS';

    begin
        delete from public.memorial_sessions where session_id = 'mem_sess_AAAAAAAAAAAAAAAA';
        raise exception 'FAIL anon_delete: apagou sessão como anon';
    exception when insufficient_privilege then null;
    end;
    begin
        delete from public.memorial_homenagens where true;
        raise exception 'FAIL anon_delete: apagou homenagens como anon';
    exception when insufficient_privilege then null;
    end;
    raise notice 'TESTE|anon_delete_bloqueado|PASS';

    begin
        perform public.memorial_purge_expired();
        raise exception 'FAIL anon_purge: anon executou memorial_purge_expired';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.memorial_retention_interval();
        raise exception 'FAIL anon_retencao: anon leu a config de retenção';
    exception when insufficient_privilege then null;
    end;
    raise notice 'TESTE|anon_purge_bloqueado|PASS';
    execute 'reset role';

    -- ---------------------------------------------------------------------
    -- 3. authenticated com claim memorial_token (sessão A) — só vê A
    -- ---------------------------------------------------------------------
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('memorial_token', tok_a)::text, true);

    select count(*) into n from public.memorial_sessions;
    if n <> 1 then
        raise exception 'FAIL posse_sessao: authenticated(A) viu % sessões (esperado 1)', n;
    end if;
    select count(*) into n from public.memorial_sessions where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    if n <> 0 then
        raise exception 'FAIL posse_sessao: authenticated(A) viu a sessão B';
    end if;
    raise notice 'TESTE|authenticated_ve_apenas_propria_sessao|PASS';

    select count(*) into n from public.memorial_messages;
    if n <> 1 then
        raise exception 'FAIL posse_mensagens: authenticated(A) viu % mensagens', n;
    end if;
    select count(*) into n from public.memorial_messages where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    if n <> 0 then
        raise exception 'FAIL posse_mensagens: authenticated(A) viu mensagem de B';
    end if;
    raise notice 'TESTE|authenticated_ve_apenas_proprias_mensagens|PASS';

    select count(*) into n from public.memorial_homenagens;
    if n <> 1 then
        raise exception 'FAIL posse_homenagens: authenticated(A) viu % homenagens', n;
    end if;
    raise notice 'TESTE|authenticated_ve_apenas_proprias_homenagens|PASS';

    -- escrever na própria sessão: permitido
    insert into public.memorial_messages (session_id, role, content)
    values ('mem_sess_AAAAAAAAAAAAAAAA', 'assistant', 'resposta da sessao A');
    raise notice 'TESTE|authenticated_grava_na_propria_sessao|PASS';

    -- escrever na sessão B: recusado pela policy
    begin
        insert into public.memorial_messages (session_id, role, content)
        values ('mem_sess_BBBBBBBBBBBBBBBB', 'user', 'tentativa de escrever em B');
        raise exception 'FAIL posse_insert: authenticated(A) escreveu na sessão B';
    exception when insufficient_privilege then null;
    end;
    raise notice 'TESTE|authenticated_nao_grava_em_outra_sessao|PASS';

    -- apagar homenagem de B: 0 linhas afetadas
    delete from public.memorial_homenagens where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    get diagnostics n = row_count;
    if n <> 0 then
        raise exception 'FAIL posse_delete: authenticated(A) apagou % homenagens de B', n;
    end if;
    raise notice 'TESTE|authenticated_nao_apaga_de_outra_sessao|PASS';

    -- atualizar sessão de B: 0 linhas
    update public.memorial_sessions set status = 'done' where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    get diagnostics n = row_count;
    if n <> 0 then
        raise exception 'FAIL posse_update: authenticated(A) alterou a sessão B';
    end if;
    raise notice 'TESTE|authenticated_nao_altera_outra_sessao|PASS';

    -- ---------------------------------------------------------------------
    -- 4. Fail-closed: sem claim / claim desconhecido => zero linhas
    -- ---------------------------------------------------------------------
    perform set_config('request.jwt.claims', '{}', true);
    select count(*) into n from public.memorial_sessions;
    if n <> 0 then raise exception 'FAIL sem_claim: viu % sessões', n; end if;
    select count(*) into n from public.memorial_messages;
    if n <> 0 then raise exception 'FAIL sem_claim: viu % mensagens', n; end if;
    raise notice 'TESTE|sem_claim_zero_linhas|PASS';

    perform set_config('request.jwt.claims', json_build_object('memorial_token', 'token-invalido')::text, true);
    select count(*) into n from public.memorial_sessions;
    if n <> 0 then raise exception 'FAIL token_invalido: viu % sessões', n; end if;
    raise notice 'TESTE|token_invalido_zero_linhas|PASS';

    -- outro usuário autenticado (sub de Auth), sem claim memorial_token: nada
    perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
    select count(*) into n from public.memorial_homenagens;
    if n <> 0 then raise exception 'FAIL usuario_sem_claim: viu % homenagens', n; end if;
    raise notice 'TESTE|usuario_auth_sem_claim_zero_linhas|PASS';
    execute 'reset role';

    -- ---------------------------------------------------------------------
    -- 5. service_role (backend): vê tudo
    -- ---------------------------------------------------------------------
    execute 'set local role service_role';
    select count(*) into n from public.memorial_sessions;
    if n <> 2 then raise exception 'FAIL service_role: viu % sessões', n; end if;
    select count(*) into n from public.memorial_messages;
    if n <> 3 then raise exception 'FAIL service_role: viu % mensagens', n; end if;
    execute 'reset role';
    raise notice 'TESTE|service_role_ve_tudo|PASS';

    -- ---------------------------------------------------------------------
    -- 6. Constraints (anti-abuso): status, session_id, tamanho, unicidade
    -- ---------------------------------------------------------------------
    execute 'set local role service_role';
    begin
        insert into public.memorial_sessions (session_id, token_sha256, status)
        values ('mem_sess_CCCCCCCCCCCCCCCC', encode(digest('tok-c','sha256'),'hex'), 'status_invalido');
        raise exception 'FAIL constraint_status: status inválido aceito';
    exception when check_violation then null;
    end;
    begin
        insert into public.memorial_sessions (session_id, token_sha256)
        values ('id curto', encode(digest('tok-d','sha256'),'hex'));
        raise exception 'FAIL constraint_session_id: session_id inválido aceito';
    exception when check_violation then null;
    end;
    begin
        insert into public.memorial_sessions (session_id, token_sha256)
        values ('mem_sess_DDDDDDDDDDDDDDDD', hash_a);  -- token repetido
        raise exception 'FAIL constraint_token_unico: token_sha256 duplicado aceito';
    exception when unique_violation then null;
    end;
    begin
        insert into public.memorial_sessions (session_id, token_sha256, card_data)
        values ('mem_sess_EEEEEEEEEEEEEEEE', encode(digest('tok-e','sha256'),'hex'),
                jsonb_build_object('blob', repeat('x', 20000)));
        raise exception 'FAIL constraint_card_tamanho: card_data > 16KB aceito';
    exception when check_violation then null;
    end;
    begin
        insert into public.memorial_homenagens (session_id, nome_falecido, artes)
        values ('mem_sess_AAAAAAAAAAAAAAAA', 'X', jsonb_build_object('img', repeat('A', 40000)));
        raise exception 'FAIL constraint_artes_tamanho: artes > 32KB aceito';
    exception when check_violation then null;
    end;
    begin
        insert into public.memorial_messages (session_id, role, content)
        values ('mem_sess_AAAAAAAAAAAAAAAA', 'system', 'role proibido');
        raise exception 'FAIL constraint_role: role inválido aceito';
    exception when check_violation then null;
    end;
    begin
        insert into public.memorial_messages (session_id, role, content)
        values ('mem_sess_ZZZZZZZZZZZZZZZZ', 'user', 'sessão inexistente');
        raise exception 'FAIL fk_sessao: mensagem órfã aceita';
    exception when foreign_key_violation then null;
    end;
    raise notice 'TESTE|constraints_anti_abuso|PASS';

    -- ---------------------------------------------------------------------
    -- 7. Retenção 7 dias: expirado sai, ativo fica, cascade leva filhos
    -- ---------------------------------------------------------------------
    select count(*) into n from public.memorial_sessions where expires_at > now() + interval '6 days';
    if n <> 2 then
        raise exception 'FAIL retencao_default: % de 2 sessões com expires_at ~7 dias', n;
    end if;
    select count(*) into n from public.memorial_sessions where expires_at <= now();
    if n <> 0 then
        raise exception 'FAIL retencao_default: % sessões já nasceram expiradas', n;
    end if;
    update public.memorial_sessions set expires_at = now() - interval '1 day'
     where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    select sessions_removed, messages_removed, homenagens_removed into r
      from public.memorial_purge_expired();
    if r.sessions_removed <> 1 or r.messages_removed < 1 or r.homenagens_removed < 1 then
        raise exception 'FAIL purge: removeu % sessões / % mensagens / % homenagens',
            r.sessions_removed, r.messages_removed, r.homenagens_removed;
    end if;
    select count(*) into n from public.memorial_sessions;
    if n <> 1 then raise exception 'FAIL purge: sobraram % sessões', n; end if;
    select count(*) into n from public.memorial_messages where session_id = 'mem_sess_BBBBBBBBBBBBBBBB';
    if n <> 0 then raise exception 'FAIL purge_cascade: mensagens de B sobreviveram'; end if;
    execute 'reset role';
    raise notice 'TESTE|retencao_7_dias_purge_cascade|PASS';

    raise notice 'TODOS_OS_TESTES_PASSARAM';
end;
$$;
