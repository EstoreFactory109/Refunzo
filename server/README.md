# eStore.Refunds server (Node / TypeScript)

Port of the .NET 8 `eStore.Refunds` backend: the HTTP API (52 endpoints) and the background workers (the old Windows service). The React port of the Blazor client is in `../client`; set `CLIENT_DIST_DIR=../client/dist` and this server serves it under `/app`.
The rule of the port is **identical behaviour, bugs included, every quirk flagged**: see `QUIRKS.md` (what is different from "correct") and `docs/PARITY_MAP.md`
(.NET method -> TS file, with the tests that pin it).

## Layout
```
src/config      env.ts            the only place process.env is read (zod)
src/db          schema (generated), CommonRepository (= CommonDatabase<T>), SQL Server type emulation (smalldatetime, GUID order)
src/repositories one class per *Database.cs, wired together by Repositories
src/http        app.ts (Express), mvc.ts (ASP.NET [ApiController] conventions), json.ts (System.Text.Json web defaults), session.ts
src/controllers the 8 controllers, 52 routes, mounted under /app/api
src/services    EmailService (+ generated templates), OTP store
src/integrations LWA, SP-API client + SigV4, SES, Stripe, file storage
src/workers     tokenPipeline.ts (steps 0-11), jobs.ts (daily / new-client / weekly)
src/queues      BullMQ queues, schedulers, workers
src/server.ts   `npm start`      API process
src/worker.ts   `npm run worker` BullMQ workers + schedulers
sql/            schema.mysql.sql, seed.amazon_regions.sql, source-export/ (catalog of the live DB)
scripts/        generators (schema, view models, e-mail templates, seed), golden-vector .NET harnesses, migration
```

## Run it
```bash
cp .env.example .env            # fill in every value; the .NET repo's committed secrets must be treated as exposed: rotate them first
npm install
mysql -e 'CREATE DATABASE refunds CHARACTER SET utf8mb4'
mysql refunds < sql/schema.mysql.sql && mysql refunds < sql/seed.amazon_regions.sql
npm start                       # API on :$PORT, base path $API_BASE_PATH (default /app/api)
npm run worker                  # in another process; needs Redis
```
Needs Node >= 20, MySQL 8.0+ (9.x tested), Redis. Data from the live database: `scripts/migrate-from-sqlserver.ts` (read its header; `--list` to find accounts, `--check` first; `--person=<id> --anonymize` copies single accounts into a local MySQL).

## Test it
```bash
npm run typecheck
npm test                                              # 395 tests, no services needed (150 more are skipped)
TEST_MYSQL_URL=mysql://root@localhost npm test        # all 739: real MySQL (throw-away databases) and a local Redis on :6379
```
Golden vectors captured from the real .NET code (fees, JSON binding, ToTitleCase, GUID ordering, password crypto) live in `test/fixtures`; regenerate with the
harnesses in `scripts/golden` (needs the .NET 8 SDK, see `scripts/golden/README.md`). `docs/EF_GENERATED_SQL.md` holds the SQL EF Core 6 generates for every
LINQ query that was ported by hand.

## What runs when (workers)
| .NET | BullMQ |
|---|---|
| main loop, one token every 15 s in batches of 5, once a day | queue `refunds-token`: concurrency 5, one start per 15 s; `daily-fanout` at 00:00 (+ once at start) |
| `NewClientThreadProc`, every 30 min | `new-client-poll` every 30 min (first run 30 min after start) |
| `WeeklyStatusEmailThreadProc`, Mondays | `weekly-status` Monday 00:00 (+ once at start on a Monday) |
The list endpoints page on the server (`?page=`, see QUIRKS.md "Paged lists") and the lists built from the daily-import tables are cached in Redis for 30 minutes; every write through the app or the worker invalidates them. After changing the database by hand run `npm run cache:flush`. `npx tsx scripts/grid-parity.ts` re-proves, against a running server, that paged answers equal the old whole-list answers.

Retries are off everywhere (`attempts: 1`), like the original. A Redis lock per token stops a daily run and a new-client run of the same token overlapping.

## Known gaps (not yet verified against the real services)
* The HTTP shape of the LWA token call, Stripe, SES and SP-API (all built against fakes); the SigV4 signer is verified against the AWS SDK's own signer.
* `scripts/migrate-from-sqlserver.ts` has never run against a real SQL Server.
* Production culture / timezone (assumed en-US / UTC) and which `EMAIL_TOGGLE_*` flags are on.

## Admin back office (eStore.Refunds.Backend)

The .NET admin tool is ported into this same server: `/admin/api` (code in `src/admin/`, notes in `ADMIN_QUIRKS.md`) with its own session cookie
`.Refunds.Admin.Session`; customers stay on `/app/api`. Both doors share the database, repositories and e-mail service.
The UI is the same React app as the customer one (`CLIENT_DIST_DIR`): its index page also answers the `/admin/...` page routes. `ADMIN_SESSION_SECRET` is optional (defaults to `SESSION_SECRET`).
New database pieces: `sql/migrations/002_admin.sql` (`BackendPersons.PasswordHash`, table `BackendPersonsTokensAccess`); `npm run rehash:passwords` now also converts the admin passwords.
Admin view models are generated with `npx tsx scripts/gen-viewmodels.ts ../eStore.Refunds.Backend/eStore.Refunds.Backend/Shared src/admin/models Admin`.

## Docker (production)

Two images, each built in two phases (build, then a slim production image; `node_modules` is never copied from the host, `npm ci` creates it inside the image).

```bash
# 1. server stack (API + worker + Redis; MySQL is your existing one) - start it first, it creates the network `refunds_edge`
cd server
cp .env.production.example .env.production      # fill in every value; DB_HOST must be the real MySQL host
docker compose up -d --build
# 2. web container (nginx: customer /app, back office /admin, proxies the API)
cd ../client
docker compose up -d --build                     # listens on port 80 (plain HTTP): put your TLS load balancer in front of it
```
- `docker-compose.local.yml` is the old throw-away stack with its own MySQL + seed (`docker compose -f docker-compose.local.yml up`).
- Run exactly one `worker`. Pictures and report files live in the volume `imageupload` (copy the original app's `ImageUpload` folder into it once).
- Starting the worker immediately runs the token pipeline against whatever database `.env.production` points to: do not start it against a copy of real data with real Amazon credentials unless you mean to.
