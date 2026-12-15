#!/usr/bin/env bash
# Corre os scripts E2E por ordem (ou os indicados) e resume. Lê e2e/.env se existir. Não toca na base de dados.
# Uso: bash e2e/run-all.sh [p0902 p1009 ...]
set -uo pipefail
cd "$(dirname "$0")"
[ -f .env ] && { set -a; . ./.env; set +a; }
: "${E2E_BASE_URL:?defina E2E_BASE_URL}" "${E2E_PASSWORD:?defina E2E_PASSWORD}"
scripts=("$@")
[ ${#scripts[@]} -eq 0 ] && scripts=($(ls p*.mjs | sed 's/\.mjs$//'))
fail=0
for s in "${scripts[@]}"; do
  mkdir -p "out/$s"
  echo "== $s"
  if ! timeout 600 node "$s.mjs" "out/$s" 2>&1 | tee "out/$s/run.log" | grep -E "^OK|^FAIL|console errors|angular warnings"; then :; fi
  grep -qE "^FAIL" "out/$s/run.log" && fail=$((fail + 1))
  grep -q "console errors: none" "out/$s/run.log" || fail=$((fail + 1))
done
echo "scripts com falhas ou erros na consola: $fail"
exit $((fail > 0))
