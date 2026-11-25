#!/usr/bin/env bash
# One-time: get the first Let's Encrypt certificate (one certificate for both names) and start nginx with it. Run from this folder:
#   LE_EMAIL=you@example.com ./init-letsencrypt.sh
# Before: the DNS A records of both names must already point to this server, and ports 80 and 443 must be open to the internet.
# Test first without hitting the Let's Encrypt limits:  LE_STAGING=1 LE_EMAIL=... ./init-letsencrypt.sh   (browsers do not trust that certificate; run it again without LE_STAGING)
set -euo pipefail
cd "$(dirname "$0")"

DOMAINS=(client.refunzo.com server.refunzo.com)
MAIN="${DOMAINS[0]}"                       # the certificate folder is named after the first name (nginx/default.conf uses it)
EMAIL="${LE_EMAIL:?set LE_EMAIL to the address that gets the certificate expiry warnings}"
STAGING_ARG=()
[ "${LE_STAGING:-0}" = "1" ] && STAGING_ARG=(--staging)

LIVE="/etc/letsencrypt/live/$MAIN"
mkdir -p data/certbot/conf data/certbot/www

echo "### 1/4 temporary self-signed certificate (nginx cannot start without one)"
docker compose run --rm --entrypoint "sh -c 'mkdir -p $LIVE && openssl req -x509 -nodes -newkey rsa:2048 -days 1 -keyout $LIVE/privkey.pem -out $LIVE/fullchain.pem -subj /CN=localhost'" certbot

echo "### 2/4 start nginx"
docker compose up -d nginx
sleep 3

echo "### 3/4 replace the temporary certificate with the real one"
docker compose run --rm --entrypoint "sh -c 'rm -rf /etc/letsencrypt/live/$MAIN /etc/letsencrypt/archive/$MAIN /etc/letsencrypt/renewal/$MAIN.conf'" certbot
DOMAIN_ARGS=(); for d in "${DOMAINS[@]}"; do DOMAIN_ARGS+=(-d "$d"); done
docker compose run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot "${STAGING_ARG[@]}" \
  --email "$EMAIL" --agree-tos --no-eff-email --cert-name "$MAIN" "${DOMAIN_ARGS[@]}"

echo "### 4/4 reload nginx and start the renewal job"
docker compose exec nginx nginx -s reload
docker compose up -d certbot
echo "Done: https://${DOMAINS[0]}  and  https://${DOMAINS[1]}"
