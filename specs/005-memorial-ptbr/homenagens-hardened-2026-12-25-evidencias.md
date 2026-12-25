# public.homenagens — RLS endurecida: evidências da aplicação (2026-12-25)

Projeto: **Memorial Vinhetas** (`gypaqfehrjsimqgpfgqs`, sa-east-1) · aplicado via Management API `POST /v1/projects/gypaqfehrjsimqgpfgqs/database/query` (idempotente: 2 execuções, HTTP 201/201).

SQL aplicado: `specs/005-memorial-ptbr/supabase-homenagens-hardened-2026-12-25.sql`.

## (a) Colunas × spec (12/12, ordem preservada)

| # | coluna | tipo | nullable | default |
|---|---|---|---|---|
| 1 | `id` | uuid | NO | `gen_random_uuid()` |
| 2 | `nome_falecido` | text | NO | — |
| 3 | `data_nascimento` | text | YES | — |
| 4 | `data_falecimento` | text | YES | — |
| 5 | `cidade_cerimonia` | text | YES | — |
| 6 | `local_cerimonia` | text | YES | — |
| 7 | `horario_cerimonia` | text | YES | — |
| 8 | `mensagem_homenagem` | text | YES | — |
| 9 | `audio_url` | text | YES | — |
| 10 | `artes` | jsonb | YES | `'{}'::jsonb` |
| 11 | `status` | text | YES | `'concluido'::text` |
| 12 | `created_at` | timestamp with time zone | NO | `now()` |

`columns_match_spec = True` (o default legado `timezone('America/Sao_Paulo', now())` foi substituído por `now()`).

## (b) RLS

`pg_class.relrowsecurity = True` · `relforcerowsecurity = False` · owner `postgres` · `pg_tables.rowsecurity = True`

## (c) Policies (2 — só SELECT e INSERT; nenhuma de UPDATE/DELETE)

| policy | cmd | roles | qual | with_check |
|---|---|---|---|---|
| `homenagens_insert_publico` | INSERT | {anon,authenticated} | — | `true` |
| `homenagens_select_publico` | SELECT | {anon,authenticated} | `true` | — |

## (d) Privilégios efetivos (`has_table_privilege`)

| role | SELECT | INSERT | UPDATE | DELETE | TRUNCATE |
|---|---|---|---|---|---|
| anon | True | True | False | False | False |
| authenticated | True | True | False | False | False |
| postgres | True | True | True | True | True |
| service_role | True | True | True | True | True |

`role_table_grants`: [{"grantee": "anon", "privs": "INSERT,SELECT"}, {"grantee": "authenticated", "privs": "INSERT,SELECT"}, {"grantee": "postgres", "privs": "DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE"}, {"grantee": "service_role", "privs": "DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE"}]

Índices: `homenagens_pkey`, `idx_homenagens_created_at`, `idx_homenagens_nome`

## (e) Testes HTTP reais com a chave publicável (`sb_publishable_…`, sem valor no repositório)

| teste | HTTP | resultado |
|---|---|---|
| anon SELECT `/rest/v1/homenagens?select=id&limit=1` | 200 | `[]` |
| anon INSERT (linha de teste `Teste RLS platform 2026-12-25`) | 201 | 201 com `id` = `abdeebee-b8e1-408d-849a-70ef5e9fd0b1` |
| anon UPDATE `PATCH …?id=eq.<id>` | 401 | `42501` — permission denied for table homenagens |
| anon DELETE `DELETE …?id=eq.<id>` | 401 | `42501` — permission denied for table homenagens |
| service_role DELETE (limpeza da linha de teste) | 204 | linha removida |
| anon SELECT após limpeza | 200 | `[]` |
| contagem final via SQL | — | `[{"n": 0}]` |

## O que NÃO foi feito (escopo)

- Nenhuma migração de dados, nenhum registro criado (a linha de teste foi removida; contagem final = 0).
- O `memorial-api` não foi apontado para este Supabase.
- Nenhuma rotina de retenção/expurgo nem coluna de expiração foi criada.
- O RLS R3 por sessão (`memorial_token`) não foi aplicado nesta etapa (ordem do Kevinny 25/dez).
