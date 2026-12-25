# Verificação independente — `public.homenagens` (RLS endurecida, 2026-12-25)

**Autor:** Security · **Data:** 2026-12-25 · **Modo:** SOMENTE LEITURA (nada alterado no projeto)
**Projeto:** "Memorial Vinhetas" `gypaqfehrjsimqgpfgqs` · `sa-east-1` · org `imperial.bertopolis`
(`zkayxicfwvbcjekepjta`) · `status = ACTIVE_HEALTHY`
**Credencial usada:** PAT em `/opt/data/.env` (`SUPABASE_ACCESS_TOKEN_MEMORIAL`), nenhum valor impresso.
**Alvo verificado:** `specs/005-memorial-ptbr/supabase-homenagens-hardened-2026-12-25.sql` (main `9e2c9eb`, PR #7) e as
evidências do `@platform` em `homenagens-hardened-2026-12-25-evidencias.md`.

## Veredito

**Confere.** O estado lido na fonte (Management API `POST /v1/projects/{ref}/database/query`) reproduz
exatamente o que o `@platform` aplicou e reportou, e o modelo atende ao pedido do Kevinny
(**anon no máximo SELECT+INSERT; UPDATE/DELETE só `service_role`**). Nenhum furo de controle de acesso
encontrado. 4 observações/riscos residuais em §4 (nenhum bloqueia a etapa; todos são da decisão de escopo
"só estrutura").

## 1. Leitura de volta na fonte (independente)

| Item | Lido na fonte | Bate com o reportado |
|---|---|---|
| Colunas | **12**, ordem da spec 004/2026-11-26: `id uuid NO gen_random_uuid()`, `nome_falecido text NO`, `data_nascimento`, `data_falecimento`, `cidade_cerimonia`, `local_cerimonia`, `horario_cerimonia`, `mensagem_homenagem`, `audio_url` (text YES), `artes jsonb YES '{}'::jsonb`, `status text YES 'concluido'::text`, `created_at timestamptz NO now()` | ✔ |
| Fuso | `created_at` default `now()` (o `timezone('America/Sao_Paulo', now())` do DDL legado **não** está lá) | ✔ (achado M1 corrigido) |
| RLS | `relrowsecurity = true`, `relforcerowsecurity = false`, owner `postgres` | ✔ |
| Policies | **2**: `homenagens_insert_publico` (INSERT, {anon,authenticated}, `with_check true`), `homenagens_select_publico` (SELECT, {anon,authenticated}, `qual true`). Zero policy de UPDATE/DELETE/ALL; zero policy em qualquer outra tabela de `public` | ✔ |
| ACL efetiva (`aclexplode`) | `anon = a,r` · `authenticated = a,r` · `service_role = a,r,w,d,D,x,t,m` · `postgres = a,r,w,d,D,x,t,m` | ✔ (o `m` = MAINTAIN não aparecia no relatório do platform) |
| Índices | `homenagens_pkey (id)`, `idx_homenagens_created_at (created_at DESC)`, `idx_homenagens_nome (nome_falecido)` | ✔ |
| Linhas | `count(*) = 0` antes e depois dos meus testes | ✔ |
| Papéis | `anon`/`authenticated`: `rolsuper=false, rolbypassrls=false`; `service_role`: `rolbypassrls=true, rolcanlogin=false` | ✔ |
| Superfície | `public` tem só `homenagens`; 0 funções, 0 triggers, 0 sequences, 0 grants em não-tabelas; `anon` sem `CREATE` em `public` | ✔ |

## 2. Testes HTTP reais (só negativas — nenhuma linha criada)

Chave **publicável nova** (`sb_publishable_…`) **e** chave **anon legacy** (JWT `eyJ…`) — as duas mapeiam
para o papel `anon` e deram o **mesmo** resultado:

| teste | HTTP | corpo | leitura |
|---|---|---|---|
| `GET /rest/v1/homenagens?select=id&limit=1` | **200** | `[]` | SELECT público permitido |
| `PATCH /rest/v1/homenagens?id=eq.<uuid>` | **401** | `42501 permission denied for table homenagens` | UPDATE recusado **no privilégio** (antes de qualquer linha) |
| `DELETE /rest/v1/homenagens?id=eq.<uuid>` | **401** | `42501 permission denied for table homenagens` | DELETE recusado idem |
| `POST /rest/v1/homenagens {"nome_falecido": null}` | **400** | `23502 not-null violation` | prova o grant de INSERT **sem criar linha** |
| `POST …?id=eq.<uuid>` (PATCH disfarçado) | **400** | `23502` | idem, não virou UPDATE |

`count(*)` após os testes = **0**. Nota: o `42501` é a primeira barreira (privilégio revogado); mesmo que
alguém concedesse o privilégio por engano, **não existe policy** de UPDATE/DELETE — as duas camadas fecham
juntas, como o SQL descreve.

## 3. Schema × spec 004 (2026-11-26)

- **Nomes, tipos, nulidade e ordem: 12/12 idênticos** à tabela do DDL legado (`8011279`), sem drift e sem
  colunas de outro spec (nada de `session_id`/`expires_at` nesta etapa) — confere com o escopo da ordem.
- **Única diferença intencional:** `created_at DEFAULT now()` em vez de `timezone('America/Sao_Paulo', now())`
  — é a correção do achado M1 (o default antigo gravava 3 h atrás do instante real num `timestamptz`).
- **Diferença de contrato (não de coluna):** as 3 policies públicas do DDL de 2026-11-26 (SELECT/INSERT/**DELETE**
  `USING (true)`) foram substituídas por 2 (SELECT/INSERT) com privilégio explícito de `UPDATE/DELETE` revogado.
  O `DELETE` público do DDL legado **não** existe mais — era o achado C1 do parecer de 24/dez.
- Comparação com o alvo R3 (`specs/004-supabase-schema.sql` no meu branch): esta etapa é o **meio do caminho**
  deliberado — tabela única, sem posse por sessão, sem retenção. O R3 (tabelas `memorial_sessions`/
  `memorial_messages`/`memorial_homenagens`, posse por `token_sha256`, retenção configurável) **continua
  pendente** e é incompatível de forma drop-in (ver `rls-audit-2026-12-24.md` §2.6-bis).

## 4. Observações e riscos residuais (nenhum fura o pedido do Kevinny)

1. **Sem `CHECK` constraints → superfície de abuso do INSERT público (o ponto mais relevante).**
   `homenagens_insert_publico` é `WITH CHECK (true)` e a tabela não tem nenhum limite: um anônimo pode
   gravar `status` arbitrário (ex.: `'excluido'`), `created_at` retroativo, `artes` com base64 de vários MB,
   textos sem limite e **quantas linhas quiser** (sem rate limit no banco). Isso é inerente a "anon INSERT"
   e está dentro da ordem do Kevinny, mas recomendo — **como proposta, sem aplicar** — `CHECK`s de tamanho
   (`octet_length(artes::text) <= 32768`, `char_length(...)`) e `status in ('rascunho','concluido')`, que
   fecham o abuso **sem mudar grants nem policies**. Também não há campo de moderação: o que o anônimo
   inserir aparece direto na leitura pública (`USING (true)`).
2. **Duas gerações de chave convivem e ambas valem.** `anon` legacy (JWT `eyJ…`, 208 chars) e
   `publishable` (`sb_p…`, 46) → mesmo papel, mesmo veredito. A `anon` legacy é histórica do
   `VITE_SUPABASE_ANON_KEY` e continua válida; a `service_role` legacy (219) e a `secret` nova (`sb_s…`, 41)
   existem no projeto (nunca no cliente). Recomendação: o cliente passar a usar só a `publishable` (T2.3) e,
   quando nada mais usar a legacy, revogá-la no painel.
3. **Escopo do PAT:** `SUPABASE_ACCESS_TOKEN_MEMORIAL` enxerga a org `imperial.bertopolis` inteira, que
   também tem o projeto `sweutcwlubznbjukevka` ("karaoke da lett", `us-west-2`, `ACTIVE_HEALTHY`). Não é
   problema do memorial, mas é um segredo mais amplo que o necessário — vale registrar no cofre.
4. **Informativos, sem ação:** `relforcerowsecurity = false` (owner `postgres` tem `BYPASSRLS`; `anon`/
   `authenticated` são não-owners, então a RLS vale para eles — padrão Supabase). `storage.buckets` = **0
   buckets**; `storage.objects`/`buckets` têm RLS ligada e **zero** policy para `anon`/public (o grant
   default do Supabase não se traduz em acesso). `auth.users`/`auth.sessions`/`auth.identities`/
   `vault.secrets`: `anon` sem SELECT/INSERT; `vault` sem `USAGE` para `anon`. `/rest/v1/secrets|buckets|
   users|objects` → `404 PGRST205` (não estão no schema exposto pelo PostgREST).

## 5. Compatibilidade da migração R3 com este estado (ajuste no repo, sem tocar o projeto)

Com a tabela criada em 2026-12-25, o `specs/005-memorial-ptbr/migration-r3-legado.sql` precisa derrubar
também as **policies novas** (`homenagens_select_publico`, `homenagens_insert_publico`) — antes ele só
conhecia os nomes de 2026-11-26 e a policy de INSERT público sobreviveria ao rename. Corrigido e provado:

- `scripts/sql/memorial_hardened_fixture.sql` (estado real de hoje: 12 colunas, 2 policies, 2 linhas)
- `scripts/verify_supabase_migration_hardened.sh` → `MIGRACAO|total_legado=2|migradas=2|quarentena=0|sessoes_legado=2`
  e `TESTE|policies_do_hardened_derrubadas|PASS`, `legado_sem_grant_publico|PASS`, `ids_e_status_preservados|PASS`,
  `anon_bloqueado_nos_dois_lados|PASS` — `RESULTADO: OK`.

## 6. O que NÃO foi feito

Nenhuma escrita no projeto (0 linhas antes e depois; nenhum DDL, nenhuma policy, nenhum grant alterado,
nenhum dado criado ou removido); nenhuma chave ou token impresso. A aplicação do R3 e a decisão de retenção
continuam no cartão `t_06d739c2`, aguardando ordem do Kevinny.
