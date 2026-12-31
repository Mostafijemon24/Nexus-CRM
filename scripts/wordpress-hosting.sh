#!/usr/bin/env bash
# Switches WordPress hosting on this server on or off. Off only stops the service; the websites and their files stay.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Run ./install.sh first."; exit 1; }
put() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '\n%s=%s\n' "$1" "$2" >> .env; fi; }
have() { sed -n "s/^$1=//p" .env | tail -n 1; }
profiles="$(have COMPOSE_PROFILES | tr ',' '\n' | grep -vx wordpress | grep . | paste -sd, - || true)"
websites() { docker ps -aq --filter label=nexus.hoster="$1"; }
case "${1:-}" in
  on)
    [ -n "$(have HOSTER_KEY)" ] || put HOSTER_KEY "$(openssl rand -hex 32)"
    zone="${2:-}"
    if [ -n "$zone" ]; then [[ "$zone" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "This address is not right: $zone"; exit 1; }; put HOSTER_ZONE "$zone"; fi
    put COMPOSE_PROFILES "${profiles:+$profiles,}wordpress"
    docker compose up -d --build
    zone="$(have HOSTER_ZONE)"; echo; echo "WordPress hosting is on. Free addresses end with .${zone:-sites.$(have BASE_DOMAIN)}"
    echo "The DNS entry *.${zone:-sites.$(have BASE_DOMAIN)} must lead to this server.";;
  off)
    put COMPOSE_PROFILES "$profiles"
    docker compose --profile wordpress stop hoster
    for k in site gate db; do ids="$(websites $k)"; [ -z "$ids" ] || docker stop $ids >/dev/null; done
    put HOSTER_KEY ""; docker compose up -d
    echo "WordPress hosting is off. Files, databases and backups of the websites are still here.";;
  *) echo "Use: ./scripts/wordpress-hosting.sh on [address for free websites]   or   off"; exit 1;;
esac
