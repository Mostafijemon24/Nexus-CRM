#!/usr/bin/env bash
# Makes the .env file with fresh secrets and starts everything. Safe to run again: an existing .env is never changed.
set -euo pipefail
cd "$(dirname "$0")"
if [ "${1:-}" = video ] && [ ! -f .env ]; then echo "Run ./install.sh with the address of your CRM first."; exit 1; fi
command -v docker >/dev/null || { echo "Docker is not installed. See INSTALL.md, step 2."; exit 1; }
if [ ! -f .env ]; then
  domain="${1:-}"
  [ -n "$domain" ] || read -rp "Main address of your CRM (for example crm.yourcompany.com): " domain
  [[ "$domain" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "This address is not right: $domain"; exit 1; }
  secret() { openssl rand -hex 24; }
  umask 077
  sed -e "s|^BASE_DOMAIN=.*|BASE_DOMAIN=$domain|" -e "s|^DB_OWNER_PASSWORD=.*|DB_OWNER_PASSWORD=$(secret)|" -e "s|^DB_APP_PASSWORD=.*|DB_APP_PASSWORD=$(secret)|" \
      -e "s|^MASTER_KEY=.*|MASTER_KEY=$(openssl rand -base64 32)|" -e "s|^INTERNAL_KEY=.*|INTERNAL_KEY=$(secret)|" -e "s|^SETUP_CODE=.*|SETUP_CODE=$(openssl rand -hex 6)|" .env.example > .env
fi
# ./install.sh video [recording] [443]: turns the video server on; recording adds the recorder, 443 the detour for networks that let nothing else through.
# What is not named is turned off. ./install.sh video off turns everything off.
if [ "${1:-}" = video ]; then
  for x in "${@:2}"; do [[ "$x" =~ ^(recording|443|off)$ ]] || { echo "Not known: $x. Use recording, 443 or off."; exit 1; }; done
  put() { grep -q "^$1=" .env && sed -i "s|^$1=.*|$1=$2|" .env || echo "$1=$2" >> .env; }
  have() { sed -n "s/^$1=//p" .env; }
  asked() { [[ " ${*:2} " == *" $1 "* ]]; }
  profiles="$(have COMPOSE_PROFILES | tr ',' '\n' | { grep -vxE 'video|recording|' || true; } | paste -sd, -)"
  put VIDEO_RECORDING ""; put VIDEO_REDIS ""; put VIDEO_TURN_PORT ""; put CADDY_IMAGE ""; put CADDY_MORE ""
  if asked off "$@"; then
    put COMPOSE_PROFILES "$profiles"; put VIDEO_API ""; put VIDEO_TURN ""
    docker compose --profile video --profile recording rm -sf livekit recorder video-redis
  else
    [ -n "$(have VIDEO_DOMAIN)" ] || put VIDEO_DOMAIN "video.$(have BASE_DOMAIN)"
    [ -n "$(have VIDEO_KEY)" ] || { put VIDEO_KEY "crm$(openssl rand -hex 6)"; put VIDEO_SECRET "$(openssl rand -hex 32)"; }
    put VIDEO_API http://livekit:7880; profiles="${profiles:+$profiles,}video"
    if asked recording "$@"; then profiles="$profiles,recording"; put VIDEO_RECORDING on; put VIDEO_REDIS video-redis:6379
    else docker compose --profile recording rm -sf recorder video-redis; fi
    echo "Video address: https://$(have VIDEO_DOMAIN). It must lead to this server."
    if asked 443 "$@"; then
      docker build --pull -t nexus-crm-caddy:local deploy/caddy
      [ -n "$(have VIDEO_TURN)" ] || put VIDEO_TURN "turn.$(have BASE_DOMAIN)"
      put VIDEO_TURN_PORT 443; put CADDY_IMAGE nexus-crm-caddy:local; put CADDY_MORE /etc/caddy/more/turn.caddy
      echo "Address of the detour: $(have VIDEO_TURN). It must lead to this server, too."
    else put VIDEO_TURN ""; fi
    put COMPOSE_PROFILES "$profiles"
    echo "Open in the firewall: 7881/tcp, 7882-7892/udp, 3478/udp."
  fi
fi
docker compose up -d --build
echo
echo "Ready. Open: https://$(sed -n 's/^BASE_DOMAIN=//p' .env)"
echo "Setup code:  $(sed -n 's/^SETUP_CODE=//p' .env)"
echo "Now keep a copy of the file .env somewhere outside this server."
