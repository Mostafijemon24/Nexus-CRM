#!/usr/bin/env bash
# Makes the .env file with fresh secrets and starts everything. Safe to run again: an existing .env is never changed.
set -euo pipefail
cd "$(dirname "$0")"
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
docker compose up -d --build
echo
echo "Ready. Open: https://$(sed -n 's/^BASE_DOMAIN=//p' .env)"
echo "Setup code:  $(sed -n 's/^SETUP_CODE=//p' .env)"
echo "Now keep a copy of the file .env somewhere outside this server."
