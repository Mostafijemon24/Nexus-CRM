#!/usr/bin/env bash
# Changes the master key, for example when somebody who knew the file .env has left.
#   ./scripts/new-master-key.sh          makes a new key and closes everything again with it. The CRM stops for a minute or two.
#   ./scripts/new-master-key.sh again    only the closing again, with the keys that are in .env. For after a copy of the whole system from before the change was put back.
#   ./scripts/new-master-key.sh finish   throws the old key away. Links in emails that were sent before stop working then, so wait some weeks.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Run ./install.sh first."; exit 1; }
umask 077
put() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '\n%s=%s\n' "$1" "$2" >> .env; fi; }
have() { sed -n "s/^$1=//p" .env | tail -n 1; }
rekey() { docker compose run --rm -T migrate node server/rekey.ts "$@"; }
case "${1:-}" in
  '')
    [ -z "$(have MASTER_KEY_OLD)" ] || { echo "The last change is not finished. Run: ./scripts/new-master-key.sh finish"; exit 1; }
    [ -n "$(have MASTER_KEY)" ] || { echo "There is no MASTER_KEY in .env."; exit 1; }
    copy=".env.before-$(date +%Y%m%d-%H%M%S)"; cp -p .env "$copy"; chmod 600 "$copy"
    old="$(have MASTER_KEY)"; docker compose stop app worker; docker compose --profile voice stop voice
    put MASTER_KEY_OLD "$old"; put MASTER_KEY "$(openssl rand -base64 32)"
    if ! rekey; then
      cp -p "$copy" .env; docker compose up -d
      echo "The key was not changed. The CRM runs with the old one."; exit 1
    fi
    docker compose up -d
    echo "The new key is in use. Copy the file .env to your safe place outside this server now."
    echo "The old file is here as $copy. Backups can still be opened with the recovery key."
    echo "In some weeks, run: ./scripts/new-master-key.sh finish";;
  again)
    [ -n "$(have MASTER_KEY_OLD)" ] || { echo "Put the key from before into .env as MASTER_KEY_OLD first."; exit 1; }
    docker compose stop app worker; docker compose --profile voice stop voice; ok=0; rekey || ok=1; docker compose up -d; exit $ok;;
  finish)
    [ -n "$(have MASTER_KEY_OLD)" ] || { echo "There is no old key to throw away."; exit 0; }
    rekey check || { echo "The old key is still needed, so it stays. Hosted websites get the new one by themselves within some hours. Try again later."; exit 1; }
    put MASTER_KEY_OLD ""; docker compose up -d
    echo "The old key is gone from this server's .env. Delete the files .env.before-* here."
    echo "Keep one old copy of .env in your safe place for as long as you keep copies of the whole system from before the change.";;
  *) echo "Use: ./scripts/new-master-key.sh   then later   ./scripts/new-master-key.sh finish"; exit 1;;
esac
