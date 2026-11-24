# CI/CD (GitHub Actions)

One repository (`Refunds/`, only `client/` and `server/` are committed), two workflows in the repository root, because GitHub only runs workflows from the root `.github/`: `.github/workflows/server.yml` and `.github/workflows/client.yml`. Each runs only when files under its own folder (or the workflow / `.github/scripts` themselves) change. The shared deploy script is `.github/scripts/remote-deploy.sh`.

| Event | What runs |
|---|---|
| Pull request | typecheck, tests (server: real MySQL 8 + Redis 7 as service containers), build, and the production Docker image is built (not pushed) |
| Push to `main` | the same, then the image is pushed to GitHub Container Registry (`ghcr.io/<owner>/<repo>:sha-<commit>` and `:latest`) and deployed to the `staging` environment |
| Manual run with `rollback_tag` | skips tests and build, deploys that earlier image (for example `sha-0123...`) |

A failed test or build never deploys. Deployments of one environment never overlap (`concurrency`). The images are built for `linux/amd64`; change `platforms` if the host is ARM.

## How a deployment works
1. The workflow copies `docker-compose.yml` to the host and logs the host in to GHCR with the run's own `GITHUB_TOKEN` (no stored registry password).
2. `.github/scripts/remote-deploy.sh` runs on the host: pulls the image, `docker compose up -d --no-build`, waits until every service is healthy (the worker, which has no health check, must stay running for 15 s).
3. If a service does not become ready, it prints the logs and starts the **last good image** again (kept in `.last_good_SERVER_IMAGE` / `.last_good_CLIENT_IMAGE` next to the compose file). If the new image cannot even be pulled, the running version is not touched.
4. Database changes are NOT run by the pipeline: apply `sql/migrations/*.sql` yourself before deploying code that needs them.

## One-time setup
**On the host** (Docker with the compose plugin, a deploy user in the `docker` group):
```bash
sudo mkdir -p /opt/refunds/server /opt/refunds/client && sudo chown -R deploy:deploy /opt/refunds
# server: put the secrets file next to the compose file (it is never in git or in the image)
cp .env.production.example /opt/refunds/server/.env.production   # fill in the real values
```
First server deploy creates the network `refunds_edge`; deploy the server before the client.

**In GitHub, once (it is one repository now):** Settings -> Environments -> `staging` (add required reviewers there if a deployment should wait for an approval), then:

| Kind | Name | Value |
|---|---|---|
| Environment secret | `DEPLOY_HOST` | host name or IP |
| Environment secret | `DEPLOY_USER` | the deploy user |
| Environment secret | `DEPLOY_SSH_KEY` | private key of a key pair used only for deploying (`ssh-keygen -t ed25519`; public half in the host's `~/.ssh/authorized_keys`) |
| Environment secret | `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 <host>`, checked against the real host key |
| Environment variable | `DEPLOY_PATH_SERVER` | `/opt/refunds/server` |
| Environment variable | `DEPLOY_PATH_CLIENT` | `/opt/refunds/client` |

Package visibility: the first push creates the GHCR package; in the package settings give the repository access (Manage Actions access) so `GITHUB_TOKEN` can pull it from the host.

## Adding production later
Copy the `deploy` job with `environment: production` (and required reviewers), its own secrets and a trigger such as a version tag, reusing the same image that staging already ran.

## Not covered (decide later)
Dependabot for npm / Docker / Actions updates, image vulnerability scanning, pinning the actions to commit SHAs, smoke tests against the staging URL after the deploy.
