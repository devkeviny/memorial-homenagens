-- ==============================================================================
-- Bootstrap dos papéis do Supabase para o harness local (NÃO vai ao projeto real:
-- lá `anon`, `authenticated` e `service_role` já existem com estes atributos).
-- ==============================================================================
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        -- No Supabase, service_role tem BYPASSRLS; é o papel do backend.
        create role service_role nologin bypassrls;
    end if;
end;
$$;

grant usage on schema public to anon, authenticated, service_role;
