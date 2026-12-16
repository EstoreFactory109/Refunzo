# HTTPS proxy (nginx + Let's Encrypt)

```
internet ──443──> nginx (this stack) ──> web:8080     refunzo.estorefactory.com   the React app, and it forwards /app/api, /admin/api, /app/imageupload to the API
                                    ├──> server:5000  refunzo.estorefactory.com/internal/v1   eStore Factory's calls, straight to the API
                                    ├──> 308          client.refunzo.com          the old address: sent to refunzo.estorefactory.com, path kept
                                    └──> server:5000  server.refunzo.com          the API directly (testing / tools; the browser app does not use it)
internet ──80───> nginx: answers the certificate challenge, redirects everything else to https
```

The browser app calls the API with a relative path (`/app/api`) and a cookie session, so **the app must be used through `refunzo.estorefactory.com`**. It is under
estorefactory.com so eStore Factory's sign-in cookie reaches it (shared login). Calling `server.refunzo.com` from the app would need CORS and cross-site
cookies; it is not set up that way.

This stack uses stock images, so it is **not** part of the CI/CD pipeline: set it up once by hand, change it rarely.

## One-time setup

1. **DNS**: three `A` records, `refunzo.estorefactory.com`, `client.refunzo.com` and `server.refunzo.com`, all pointing at the server's public IP. Use an
   Elastic IP, otherwise the IP changes when the instance restarts. Check from your laptop: `nslookup refunzo.estorefactory.com` (and the other two).
2. **AWS security group** of the instance: inbound TCP **80** and **443** from anywhere (`0.0.0.0/0`). Port 22 stays restricted to your IP.
3. **Server stack first**: it creates the Docker network `refunds_edge`. `cd /opt/refunzo/server && docker compose ps` must show the api healthy.
4. **Client stack without the published port 80**: push the change of `client/docker-compose.yml` (CI/CD redeploys it). From that moment the old
   `http://<server-ip>/` no longer answers: that is expected, the proxy replaces it. (Port 80 must be free for the proxy.)
5. **Copy this folder** to the server and get the certificate:
   ```bash
   scp -r server/deploy/proxy deploy@<server>:/opt/refunzo/proxy        # from the repository root, on your machine
   cd /opt/refunzo/proxy
   LE_EMAIL=you@yourcompany.com ./init-letsencrypt.sh
   ```
   To rehearse without the Let's Encrypt limits first: `LE_STAGING=1 LE_EMAIL=... ./init-letsencrypt.sh` (browsers distrust that certificate), then
   `rm -rf data` and run it again without `LE_STAGING`.
6. **Server settings** (`/opt/refunzo/server/.env.production`): `APP_PUBLIC_URL=https://refunzo.estorefactory.com/app`, because e-mail links, the Amazon
   return address and the shared login's origin check are built from it.
   Then `docker compose up -d --no-build api worker` (with `SERVER_IMAGE` exported) to apply it.

## Check

```bash
curl -sI https://refunzo.estorefactory.com/healthz | head -1   # HTTP/2 200
curl -sI https://refunzo.estorefactory.com/app/ | head -1      # HTTP/2 200
curl -s -X POST https://refunzo.estorefactory.com/internal/v1/ping   # JSON from the API (401 without a token), not nginx's 404 page
curl -sI https://client.refunzo.com/app/ | grep -i location    # https://refunzo.estorefactory.com/app/
curl -sI http://refunzo.estorefactory.com/ | head -2           # 301 -> https
curl -sI https://server.refunzo.com/app/api/ | head -1         # answered by the Node API (any status except 502)
docker compose exec certbot certbot certificates               # two certificates, expiry dates
```

## Operations

- Renewal is automatic (the `certbot` container tries twice a day, nginx reloads every 6 hours). Certificates last 90 days, renewed when under 30 left.
- Change the config: edit `nginx/default.conf`, then `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`.
- Logs: `docker compose logs -f nginx`. A `502` means the client or server stack is down or not on the network `refunds_edge`.
- Back up `data/certbot/conf` if you do not want to request the certificate again after losing the server (not critical: it can be re-issued).
- Add `Strict-Transport-Security` once you are sure of HTTPS.

## Moving to refunzo.estorefactory.com (a server that already runs with client.refunzo.com)

The order matters: nginx refuses to start with a config that names a certificate that does not exist yet.

1. DNS: an `A` record `refunzo.estorefactory.com` -> this server's IP. Wait until `nslookup refunzo.estorefactory.com` answers it.
2. Get its certificate while the OLD config is still running (the port-80 block answers the challenge for any name):
   ```bash
   cd /opt/refunzo/proxy
   docker compose run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot \
     --email you@yourcompany.com --agree-tos --no-eff-email --cert-name refunzo.estorefactory.com -d refunzo.estorefactory.com
   ```
3. Copy the new `nginx/default.conf` here, then `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`.
4. Server settings: `APP_PUBLIC_URL=https://refunzo.estorefactory.com/app`, then restart api and worker (step 6 above).
5. Run the checks above. People signed in on client.refunzo.com sign in once more on the new address (a session cookie belongs to one address).
