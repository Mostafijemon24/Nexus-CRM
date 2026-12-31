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
# ./install.sh video [recording]: turns the video server on, or adds the recorder. ./install.sh video off turns both off.
if [ "${1:-}" = video ]; then
  put() { grep -q "^$1=" .env && sed -i "s|^$1=.*|$1=$2|" .env || echo "$1=$2" >> .env; }
  have() { sed -n "s/^$1=//p" .env; }
  profiles="$(have COMPOSE_PROFILES | tr ',' '\n' | { grep -vxE 'video|recording|' || true; } | paste -sd, -)"
  if [ "${2:-}" = off ]; then
    put COMPOSE_PROFILES "$profiles"; put VIDEO_API ""; put VIDEO_RECORDING ""; put VIDEO_REDIS ""
    docker compose --profile video --profile recording rm -sf livekit recorder video-redis
  else
    [ -n "$(have VIDEO_DOMAIN)" ] || put VIDEO_DOMAIN "video.$(have BASE_DOMAIN)"
    [ -n "$(have VIDEO_KEY)" ] || { put VIDEO_KEY "crm$(openssl rand -hex 6)"; put VIDEO_SECRET "$(openssl rand -hex 32)"; }
    put VIDEO_API http://livekit:7880; profiles="${profiles:+$profiles,}video"
    if [ "${2:-}" = recording ]; then profiles="$profiles,recording"; put VIDEO_RECORDING on; put VIDEO_REDIS video-redis:6379; else put VIDEO_RECORDING ""; put VIDEO_REDIS ""; fi
    put COMPOSE_PROFILES "$profiles"
    echo "Video address: https://$(have VIDEO_DOMAIN). It must lead to this server."
    echo "Open in the firewall: 7881/tcp, 7882-7892/udp, 3478/udp."
  fi
fi
docker compose up -d --build
echo
echo "Ready. Open: https://$(sed -n 's/^BASE_DOMAIN=//p' .env)"
echo "Setup code:  $(sed -n 's/^SETUP_CODE=//p' .env)"
echo "Now keep a copy of the file .env somewhere outside this server."
