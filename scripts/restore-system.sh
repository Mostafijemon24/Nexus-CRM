#!/usr/bin/env bash
# Puts a copy of the whole system back.   ./scripts/restore-system.sh copy.nxb
# The present database is kept under the name nexus_old, so this can be undone.
set -euo pipefail
file="$(realpath "${1:?Give the backup file: ./scripts/restore-system.sh copy.nxb}")"
cd "$(dirname "$0")/.."
[ -n "${RECOVERY_KEY:-}" ] || read -rsp "Recovery key: " RECOVERY_KEY; echo; export RECOVERY_KEY
sql() { docker compose exec -T db psql -v ON_ERROR_STOP=1 -qAt -U nexus_owner -d postgres -c "$1"; }
docker compose up -d --wait db
docker compose run --rm -T migrate                         # makes the limited database user on a new server
echo "Opening the copy..."
sql "drop database if exists nexus_new with (force)"; sql "create database nexus_new"
docker compose run --rm -T -e RECOVERY_KEY -v "$file:/copy.nxb:ro" app sh -c 'umask 077; mkdir -p /data/tmp; trap "rm -f /data/tmp/x.dump" EXIT; node scripts/open-backup.ts /copy.nxb --out /data/tmp/x.dump && cat /data/tmp/x.dump' \
  | docker compose exec -T db pg_restore --exit-on-error --no-owner -U nexus_owner -d nexus_new
[ "$(docker compose exec -T db psql -qAt -U nexus_owner -d nexus_new -c 'select count(*) from migrations')" -gt 0 ]
docker compose stop app worker; docker compose --profile voice stop voice   # a program that is still connected would hold the database
sql "drop database if exists nexus_old with (force)"
sql "alter database nexus rename to nexus_old"; sql "alter database nexus_new rename to nexus"
docker compose up -d
echo "Done. The database from before is still there as nexus_old."
