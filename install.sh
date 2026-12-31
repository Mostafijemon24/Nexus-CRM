#!/usr/bin/env bash
# Makes the .env file with fresh secrets and starts everything. Safe to run again: an existing .env is never changed.
set -euo pipefail
cd "$(dirname "$0")"
if [[ "${1:-}" =~ ^(video|voice|update)$ ]] && [ ! -f .env ]; then echo "Run ./install.sh with the address of your CRM first."; exit 1; fi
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
chmod 600 .env   # only the owner of the file may read the secrets, also when it was copied here from another place
put() { grep -q "^$1=" .env && sed -i "s|^$1=.*|$1=$2|" .env || echo "$1=$2" >> .env; }
have() { sed -n "s/^$1=//p" .env; }
# ./install.sh video [recording] [443]: turns the video server on; recording adds the recorder, 443 the detour for networks that let nothing else through.
# What is not named is turned off. ./install.sh video off turns everything off.
if [ "${1:-}" = video ]; then
  for x in "${@:2}"; do [[ "$x" =~ ^(recording|443|off)$ ]] || { echo "Not known: $x. Use recording, 443 or off."; exit 1; }; done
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
# ./install.sh voice [public IPv4 address]: turns the sound service for WhatsApp calls and talking AI agents on. ./install.sh voice off turns it off. See docs/VOICE.md
if [ "${1:-}" = voice ]; then
  profiles="$(have COMPOSE_PROFILES | tr ',' '\n' | { grep -vxE 'voice|' || true; } | paste -sd, -)"
  if [ "${2:-}" = off ]; then
    put COMPOSE_PROFILES "$profiles"; put VOICE_URL ""
    docker compose --profile voice rm -sf voice
  else
    ip="${2:-$(have VOICE_IP)}"; [ -n "$ip" ] || ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
    [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Give the public IPv4 address of this server: ./install.sh voice 203.0.113.10"; exit 1; }
    if [[ "$ip" =~ ^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]]; then echo "$ip is not a public address. Give it yourself: ./install.sh voice 203.0.113.10"; exit 1; fi
    put VOICE_IP "$ip"; put VOICE_URL http://voice:3100; put COMPOSE_PROFILES "${profiles:+$profiles,}voice"
    echo "Sound service: address $ip. Open in the firewall: 40000-40119/udp."
  fi
fi
# ./install.sh update: also fetches the newest fixes of the system underneath (Node, Debian packages). Without it Docker keeps using what it fetched the first time.
if [ "${1:-}" = update ]; then docker compose build --pull; docker compose pull --ignore-buildable; fi
docker compose up -d --build
echo
echo "Ready. Open: https://$(sed -n 's/^BASE_DOMAIN=//p' .env)"
echo "Setup code:  $(sed -n 's/^SETUP_CODE=//p' .env)"
echo "Now keep a copy of the file .env somewhere outside this server."
