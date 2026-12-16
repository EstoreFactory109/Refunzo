#!/usr/bin/env bash
# One-time: get the first Let's Encrypt certificates and start nginx with them. Run from this folder:
#   LE_EMAIL=you@example.com ./init-letsencrypt.sh
# Two certificates (nginx/default.conf uses both):
#   refunzo.estorefactory.com                       the product
#   client.refunzo.com + server.refunzo.com         the old address (redirected) and the API name, in one file named after the first
# Before: the DNS A records of every name must already point to this server, and ports 80 and 443 must be open to the internet.
# Test first without hitting the Let's Encrypt limits:  LE_STAGING=1 LE_EMAIL=... ./init-letsencrypt.sh   (browsers do not trust that certificate; run it again without LE_STAGING)
# Adding the product name to a server that already has the old certificate: see README.md, "Moving to refunzo.estorefactory.com".
set -euo pipefail
cd "$(dirname "$0")"

# one entry per certificate: "<certificate name> <other names...>"
CERTS=("refunzo.estorefactory.com" "client.refunzo.com server.refunzo.com")
EMAIL="${LE_EMAIL:?set LE_EMAIL to the address that gets the certificate expiry warnings}"
STAGING_ARG=()
[ "${LE_STAGING:-0}" = "1" ] && STAGING_ARG=(--staging)

mkdir -p data/certbot/conf data/certbot/www

echo "### 1/4 temporary self-signed certificates (nginx cannot start without them)"
for c in "${CERTS[@]}"; do
  name="${c%% *}"; live="/etc/letsencrypt/live/$name"
  docker compose run --rm --entrypoint "sh -c 'mkdir -p $live && openssl req -x509 -nodes -newkey rsa:2048 -days 1 -keyout $live/privkey.pem -out $live/fullchain.pem -subj /CN=localhost'" certbot
done

echo "### 2/4 start nginx"
docker compose up -d nginx
sleep 3

echo "### 3/4 replace the temporary certificates with real ones"
for c in "${CERTS[@]}"; do
  name="${c%% *}"
  docker compose run --rm --entrypoint "sh -c 'rm -rf /etc/letsencrypt/live/$name /etc/letsencrypt/archive/$name /etc/letsencrypt/renewal/$name.conf'" certbot
  DOMAIN_ARGS=(); for d in $c; do DOMAIN_ARGS+=(-d "$d"); done
  docker compose run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot "${STAGING_ARG[@]}" \
    --email "$EMAIL" --agree-tos --no-eff-email --cert-name "$name" "${DOMAIN_ARGS[@]}"
done

echo "### 4/4 reload nginx and start the renewal job"
docker compose exec nginx nginx -s reload
docker compose up -d certbot
echo "Done: https://refunzo.estorefactory.com  (https://client.refunzo.com redirects there, https://server.refunzo.com = the API)"
