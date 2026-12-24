#!/usr/bin/env bash
# ==============================================================================
# verify_supabase_rls.sh — valida specs/004-supabase-schema.sql em Postgres 16
# descartável (docker, sem rede além da imagem local), reproduzindo os papéis
# do Supabase (anon, authenticated, service_role BYPASSRLS).
#
# Uso:  bash scripts/verify_supabase_rls.sh
# Saída: linhas TESTE|<nome>|PASS e "TODOS_OS_TESTES_PASSARAM"; exit != 0 em falha.
# Não toca nenhum projeto Supabase real e não usa credenciais.
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCHEMA="$REPO_ROOT/specs/004-supabase-schema.sql"
SELFTEST="$REPO_ROOT/scripts/sql/memorial_rls_selftest.sql"
ROLES_BOOTSTRAP="$REPO_ROOT/scripts/sql/memorial_roles_bootstrap.sql"
CONTAINER="memorial-rls-verify-$$"
PGPASSWORD="rls-verify-local-only"
IMAGE="${RLS_VERIFY_IMAGE:-postgres:16-alpine}"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "== subindo $IMAGE ($CONTAINER)"
docker run -d --rm --name "$CONTAINER" \
  -e POSTGRES_PASSWORD="$PGPASSWORD" \
  -e POSTGRES_DB=memorial_rls_verify \
  "$IMAGE" >/dev/null

# O entrypoint do Postgres sobe um servidor temporário durante o initdb e reinicia
# em seguida; exige-se que a conexão real responda antes de aplicar o schema.
ready=0
for i in $(seq 1 60); do
  if docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
      psql -U postgres -d memorial_rls_verify -X -q -t -A -c 'select 1' >/dev/null 2>&1; then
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
    psql -U postgres -d memorial_rls_verify -v ON_ERROR_STOP=1 -X -q "$@"
}

echo "== aplicando papéis do Supabase (bootstrap local)"
psql_run < "$ROLES_BOOTSTRAP"
echo "== aplicando schema (specs/004-supabase-schema.sql)"
psql_run < "$SCHEMA"
echo "== reaplicando (idempotência)"
psql_run < "$SCHEMA"

echo "== rodando selftest (scripts/sql/memorial_rls_selftest.sql)"
psql_run -c "set client_min_messages = notice" -f - < "$SELFTEST" 2>&1 \
  | grep -E 'TESTE\||TODOS_OS_TESTES_PASSARAM|ERROR|FALHA|FAIL' | sed -E 's/^psql:[^ ]* //'

rc=${PIPESTATUS[0]:-0}
if [ "$rc" -ne 0 ]; then
  echo "RESULTADO: FALHA (rc=$rc)"
  exit "$rc"
fi
echo "RESULTADO: OK"
