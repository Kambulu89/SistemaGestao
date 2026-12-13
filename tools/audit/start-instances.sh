#!/usr/bin/env bash
# Duas instâncias do backend compilado contra app_audit + balanceador na 3400. Recusa arrancar noutra base.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${AUDIT_OUT:-$HERE/out}"; mkdir -p "$OUT"
cd "$HERE/../../backend"   # requer `node ace build` feito antes
set -a; . ./.env; set +a
export DB_DATABASE=app_audit NODE_ENV=development HOST=127.0.0.1 LOG_LEVEL=info
export ATTACHMENTS_DIR="${ATTACHMENTS_DIR_OVERRIDE:-$OUT/attachments}"
[ "$DB_DATABASE" = app_audit ] || { echo "RECUSADO: base $DB_DATABASE"; exit 1; }
for p in 3401 3402; do
  (cd build && PORT=$p APP_URL=http://127.0.0.1:$p nohup node bin/server.js > $OUT/instance-$p.log 2>&1 &)
done
(nohup node $HERE/balancer.mjs 3400 http://127.0.0.1:3401 http://127.0.0.1:3402 > $OUT/balancer.log 2>&1 &)
