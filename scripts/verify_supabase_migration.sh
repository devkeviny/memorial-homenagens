#!/usr/bin/env bash
# ==============================================================================
# verify_supabase_migration.sh — valida a migração R3 do legado `public.homenagens`
# em Postgres 16 descartável (docker): fixture legada (DDL de 8011279 + 7 linhas,
# 3 delas fora das constraints R3) -> schema R3 -> migration-r3-legado.sql -> selftest.
#
# Uso:  bash scripts/verify_supabase_migration.sh
# Não toca nenhum projeto Supabase real e não usa credenciais.
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROLES="$REPO_ROOT/scripts/sql/memorial_roles_bootstrap.sql"
FIXTURE="$REPO_ROOT/scripts/sql/memorial_legacy_fixture.sql"
SCHEMA="$REPO_ROOT/specs/004-supabase-schema.sql"
MIGRATION="$REPO_ROOT/specs/005-memorial-ptbr/migration-r3-legado.sql"
SELFTEST="$REPO_ROOT/scripts/sql/memorial_migration_selftest.sql"
CONTAINER="memorial-rls-migrate-$$"
PGPASSWORD="rls-verify-local-only"
IMAGE="${RLS_VERIFY_IMAGE:-postgres:16-alpine}"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "== subindo $IMAGE ($CONTAINER)"
docker run -d --rm --name "$CONTAINER" \
  -e POSTGRES_PASSWORD="$PGPASSWORD" \
  -e POSTGRES_DB=memorial_rls_migrate \
  "$IMAGE" >/dev/null

ready=0
for i in $(seq 1 60); do
  if docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
      psql -U postgres -d memorial_rls_migrate -X -q -t -A -c 'select 1' >/dev/null 2>&1; then
    ready=$((ready + 1))
    if [ "$ready" -ge 2 ]; then break; fi
  else
    ready=0
  fi
  sleep 2
done
if [ "$ready" -lt 2 ]; then echo "postgres não ficou pronto"; exit 1; fi

psql_run() {
  docker exec -i -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
    psql -U postgres -d memorial_rls_migrate -v ON_ERROR_STOP=1 -X -q "$@"
}

echo "== papéis do Supabase (bootstrap local)"; psql_run < "$ROLES"
echo "== fixture: public.homenagens legada (DDL 8011279 + 7 linhas)"; psql_run < "$FIXTURE"
echo "== schema R3"; psql_run < "$SCHEMA"
echo "== migração R3 do legado"; psql_run < "$MIGRATION" 2>&1 | grep -E 'MIGRACAO\|' || true
echo "== migração de novo (idempotência)"
psql_run < "$MIGRATION" 2>&1 | grep -E 'MIGRACAO\|' || true

echo "== selftest da migração"
out=$(psql_run -c "set client_min_messages = notice" -f - < "$SELFTEST" 2>&1 || true)
echo "$out" | grep -E 'TESTE\||TODOS_OS_TESTES_MIGRACAO_PASSARAM|ERROR|FAIL' | sed -E 's/^psql:[^ ]* //'
if ! echo "$out" | grep -q 'TODOS_OS_TESTES_MIGRACAO_PASSARAM'; then
  echo "RESULTADO: FALHA"
  echo "$out" | tail -20
  exit 1
fi
echo "RESULTADO: OK"
