#!/usr/bin/env bash
# ==============================================================================
# verify_supabase_migration_hardened.sh — prova que a migração R3 também funciona
# partindo do estado REAL do projeto em 2026-12-25 (specs/005-memorial-ptbr/
# supabase-homenagens-hardened-2026-12-25.sql: 12 colunas, 2 policies select/insert).
#
# Uso: bash scripts/verify_supabase_migration_hardened.sh
# Postgres 16 descartável em docker; não toca nenhum projeto Supabase real.
# ==============================================================================
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROLES="$REPO_ROOT/scripts/sql/memorial_roles_bootstrap.sql"
FIXTURE="$REPO_ROOT/scripts/sql/memorial_hardened_fixture.sql"
SCHEMA="$REPO_ROOT/specs/004-supabase-schema.sql"
MIGRATION="$REPO_ROOT/specs/005-memorial-ptbr/migration-r3-legado.sql"
SELFTEST="$REPO_ROOT/scripts/sql/memorial_migration_hardened_selftest.sql"
CONTAINER="memorial-rls-hardened-$$"
PGPASSWORD="rls-verify-local-only"
IMAGE="${RLS_VERIFY_IMAGE:-postgres:16-alpine}"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$PGPASSWORD" \
  -e POSTGRES_DB=memorial_hardened "$IMAGE" >/dev/null

ready=0
for i in $(seq 1 60); do
  if docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
      psql -U postgres -d memorial_hardened -X -q -t -A -c 'select 1' >/dev/null 2>&1; then
    ready=$((ready + 1)); [ "$ready" -ge 2 ] && break
  else ready=0; fi
  sleep 2
done
[ "$ready" -lt 2 ] && { echo "postgres não ficou pronto"; exit 1; }

psql_run() {
  docker exec -i -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
    psql -U postgres -d memorial_hardened -v ON_ERROR_STOP=1 -X -q "$@"
}

psql_run < "$ROLES"
echo "== fixture: estado hardened de 2026-12-25 (2 policies públicas, 2 linhas)"
psql_run < "$FIXTURE"
echo "== schema R3"; psql_run < "$SCHEMA"
echo "== migração R3 do legado"
psql_run < "$MIGRATION" 2>&1 | grep -E 'MIGRACAO\|' || true

echo "== selftest"
out=$(psql_run -c "set client_min_messages = notice" -f - < "$SELFTEST" 2>&1 || true)
echo "$out" | grep -E 'TESTE\||TODOS_OS_TESTES_MIGRACAO_HARDENED_PASSARAM|ERROR|FAIL' | sed -E 's/^psql:[^ ]* //'
if ! echo "$out" | grep -q 'TODOS_OS_TESTES_MIGRACAO_HARDENED_PASSARAM'; then
  echo "RESULTADO: FALHA"; echo "$out" | tail -20; exit 1
fi
echo "RESULTADO: OK"
