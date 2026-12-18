# Refunzo and eStore Factory

> **Branch:** this work is on branch `feature/esf-platform-integration` of the Refunzo repository. It is **not tested in production yet and must not be merged into `main`** until the eStore Factory rollout has been tested (see eStore Factory's `docs/ESTOREFACTORY_DEPLOYMENT_GUIDE.md`).


eStore Factory now handles sign-up, the Amazon connection, the saved card and billing for Refunzo. Refunzo still does the Amazon work: fetching data, filing cases and building reports. The code is in `src/esf/`. Nothing changes until `ESF_BASE_URL` is set. Until then, Refunzo runs on its own as before.

## Settings

Refunzo's address is **https://refunzo.estorefactory.com** (moved from client.refunzo.com, which now redirects there). It has to be under
estorefactory.com: eStore Factory's sign-in cookie `esf_at` is set on `.estorefactory.com`, so only then does the shared login work.
eStore Factory's backend is SellerQI's, on `dashboard.estorefactory.com/app/platform`; its pages are on `access.estorefactory.com`.

| Variable | Value in production | What it does |
| --- | --- | --- |
| `APP_PUBLIC_URL` | `https://refunzo.estorefactory.com/app` | Refunzo's own address: e-mail links, the Amazon return address (`/app/results`), and the only page origin allowed to call `/app/api/esf/session`. |
| `ESF_BASE_URL` | `https://dashboard.estorefactory.com/app/platform` | The eStore Factory API (sign-in keys, service tokens, `/auth/refresh`, `/internal/v1`). If empty, every feature below is off. |
| `ESF_CLIENT_ID`, `ESF_CLIENT_SECRET` | printed once by SellerQI's `npm run platform:create-client -- refunzo` (in `server/`) | Refunzo's client for calling eStore Factory. Sending commission usage needs it. |
| `ESF_APP_URL` | `https://access.estorefactory.com` | eStore Factory's pages (sign-in, account and card pages). If empty, `ESF_BASE_URL` is used. |
| `ESF_SHARED_LOGIN` | `true` | A person signed in on eStore Factory is also signed in here. |
| `ESF_ADMIN_PERSON_ID` | empty (optional) | The `BackendPersons.Id` that eStore Factory's admin opens. If empty, the active Refunzo admin with the same e-mail is used. |
| `ESF_SELF_SERVE_CLOSED` | `true`, once existing customers are moved | New accounts are created on eStore Factory only. `POST /app/api/Authentication/account/create` answers 403 `SELF_SERVE_CLOSED` with `url` = eStore Factory's sign-up page. People who already have an account keep signing in and saving their card here. Needs `ESF_BASE_URL`. |

On eStore Factory (SellerQI's `.env`), set:

- `APP_REFUNZO_URL=https://refunzo.estorefactory.com/app` (the code's default already)
- `APP_REFUNZO_INTERNAL_URL=https://refunzo.estorefactory.com/internal/v1` (nginx sends `/internal/v1` straight to the API: `deploy/proxy/nginx/default.conf`)
- `APP_REFUNZO_SHARED_LOGIN=true`

Database: run `sql/migrations/007_sf_user_id.sql` and `sql/migrations/010_sf_linked_at.sql` once. They add `Persons.SfUserId`, eStore Factory's id for the person, and `Persons.SfLinkedAt`, when the person was linked (commission is only sent for reports made after it).

Amazon: the Amazon apps Refunzo connects with must list `https://refunzo.estorefactory.com/app/results` as an allowed return address
(people who connect Amazon inside Refunzo; eStore Factory's own connection uses its own address).

## What eStore Factory calls: `/internal/v1`

eStore Factory's worker makes these calls. Each one carries a 5-minute RS256 token that eStore Factory signs, with audience `refunzo` and the scope noted in the table. Refunzo checks the token against `<ESF_BASE_URL>/.well-known/jwks.json`. Every call can be sent twice without harm.

| Call | Scope | What Refunzo does |
| --- | --- | --- |
| `POST /accounts` | `accounts:write` | Finds the person by `SfUserId`. If there is none, it links the Refunzo account with the same e-mail. If there is none of those either, it creates a person: `IsClient` 1, no Refunzo password. It then stores one `PersonTokens` row per SP-API marketplace, under the region code whose `AmazonRegions.MarketPlaceId` matches; marketplaces Refunzo does not know are skipped. For a new connection it starts the first fetch at once (it adds the `new-client-poll` job) and sends the usual connection e-mails. It answers `{ appUserRef: <PersonId>, created, linked, regions, skipped }`. |
| `POST /billing-state` | `billing:write` | `payment_failed`: an active client (`IsClient` 1) becomes `IsClient` 2, so the daily fetch skips them. `active`: back to 1, but only for people eStore Factory paused who are still at 2. A status an admin set is never undone. Each message has a `seq`; one older than the last applied is ignored. |
| `POST /accounts/data-status` | `accounts:read` | `{ sfUserId }`. Has the first data fetch finished? For each active Seller Central connection it looks at its first fetch run: `ready` when every connection's first run has tasks and none is still pending, queued or running; `loading` before that, with `done` / `total` tasks; `delayed` when a connection is still loading 48 hours after it was added. eStore Factory keeps "Open tool" locked until `ready`. 404 for an unknown person. |
| `POST /accounts/export` | `accounts:export` | For moving existing customers. `{ afterId, limit ≤ 100 }`: active clients (`IsClient` 1, 2 or 3) by `Id`, with e-mail, name, phone, `sfUserId` and the argon2id `passwordHash` (a person with only the old AES password gets an argon2id hash made in memory for the export; their Refunzo row is not changed). Answers `nextAfterId` for the next page. |
| `POST /accounts/link` | `accounts:write` | `{ appUserRef, email, sfUserId }`: links an existing Refunzo person to their new eStore Factory account (sets `SfUserId` and `SfLinkedAt`). 409 when the e-mail does not match or either side is already linked elsewhere. Repeating it is harmless. |
| `POST /accounts/connections` | `accounts:export` | `{ appUserRef, sfUserId }`, for a linked person only: their working Seller Central connections (marketplace, seller id, name, refresh token, and `credentials`: `new` for Refunzo's own app, `old` for tokens made with SellerQI's old app), so eStore Factory can offer the dashboard without a reconnect. |
| `POST /data/documents` | `data:write` | A report eStore Factory (SellerQI) already fetched from Amazon: `{ sfUserId, type, marketplaceId, from, to, rows, documentId, path, token, expiresAt, gzip }`. Only `orders` is used, and only when `ESF_SHARED_ORDERS` is `compare` or `shared` (and `FETCH_SALES_SOURCE` is `shadow` or `orders`). The file waits in Redis (`refunds:esf:shared:<PersonTokenId>`, 3 days) for the connection's next daily run, whose `sharedOrders` stage downloads `<ESF_BASE_URL><path>` with `Authorization: Bearer <token>`. `compare`: Refunzo still asks Amazon; the file's whole UTC days already stored are compared day by day and ASIN, and the result is the task's note. `shared`: those days are saved to `SalesDaily` instead of asking Amazon (when no file is waiting, Amazon is asked as before). A file of another seller in the same marketplace, or for a connection Refunzo does not have, is answered `{ stored: false, reason }`. |
| `GET/POST /ping` | `system:ping` | Checks that the whole path works. |

Refusals that will never succeed answer 4xx: unknown person, bad data, or an e-mail already linked to another eStore Factory person. eStore Factory then stops retrying and alerts.

## What Refunzo sends: commission usage

The worker job `esf-usage-push` runs every 15 minutes, only when the client credentials are set.

From the 4th of each month, the fetch stores an `FBA Reimbursements` report for the month before. Its `TotalReimbursedAmount` counts only the cases Refunzo filed. For each such report of a linked person from the last 60 days, the job sends `POST /internal/v1/billing/refunzo/usage` once, with:

- `sfUserId`
- `period` (YYYY-MM)
- `region`
- `totalReimbursed`
- `currency` (from the region)
- `reportId`

eStore Factory then takes the commission:

1. It records each report once.
2. It adds 15% to a draft Stripe invoice per person, month and currency.
3. Five days later, it charges the card the person saved on eStore Factory.

If the charge fails, eStore Factory retries every 3 days, 4 times in all, and sends `billing-state`.

## Common login

When the client has no Refunzo session, it calls `POST /app/api/esf/session`, which works as follows:

- **eStore Factory cookie present:** if the person has a valid `esf_at` cookie (the eStore Factory login, on the parent domain), the call opens the normal Refunzo session (`PersonId`, `UserEmail`, `LoginSource = esf`).
- **Cookie expired:** the client renews it once at eStore Factory's `/auth/refresh` and tries again.
- **Signed out of Refunzo:** this sets `rfz_signed_out`, so the next page load does not sign the person straight back in. Only the "Continue with eStore Factory" button (`explicit: true`) does, and it clears the cookie.

Error codes: `ESF_DISABLED`, `ESF_FORBIDDEN_ORIGIN`, `ESF_SIGNED_OUT`, `ESF_NO_SESSION`, `ESF_UNAVAILABLE`, `ESF_NOT_PROVISIONED`, `ESF_NOT_ALLOWED`. Error answers carry eStore Factory's links: `signInUrl`, `refreshUrl`, `forgotUrl`, `servicesUrl`, `accountUrl` and `logoutUrl`.

With `ESF_SHARED_LOGIN=true`, Refunzo's own pages send people to eStore Factory:

- **Sign-in page:** not signed in on eStore Factory either: straight to eStore Factory's sign-in. `?direct=1` still shows the old form (for people not moved yet).
- **Password form:** a person linked to eStore Factory gets 409 `USE_ESF_SIGN_IN` (after the password check, so it reveals nothing) and is sent there.
- **Forgot password:** goes to eStore Factory's page; for linked people the old form sends no code.
- **Profile, Amazon accounts:** eStore Factory customers get a button to their eStore Factory account instead.
- **Sign-out:** also signs out of eStore Factory (`logoutUrl`).
- **Header:** an "Our other tools" menu with the Amazon Ads Automation Tool and "See all tools" (eStore Factory's services page).

**Admin:** `POST /admin/api/esf/session` opens Refunzo's back office for eStore Factory's admin (`role: admin` in `esf_at`). It uses the admin pinned by `ESF_ADMIN_PERSON_ID`, else the active Refunzo admin with the same e-mail. eStore Factory's admin page opens `https://refunzo.estorefactory.com/admin/?esf=1`, which calls it on its own. Refusals: `ESF_NOT_ADMIN`, `ESF_ADMIN_NOT_LINKED` (403).

## Card

People eStore Factory bills (`SfUserId` set) keep their card on eStore Factory. eStore Factory saves it with no charge, which replaces the old $0.50 check. For these people:

- `settings/create/payment/intent` and `settings/store/credit/card` answer 409 `CARD_AT_ESF`, with the eStore Factory account page.
- The Payments tab links to that page and shows any unpaid commission.
- `GET Authentication/session` returns this as `esf: { accountUrl, billing, loginSource }`.

People who signed up on Refunzo directly keep the old card flow until it is retired.

## Notes

- **Amazon tokens:** they are stored in plain text in `PersonTokens`, as before. eStore Factory sends them over HTTPS only.
- **Amazon app credentials:** all products use the same Amazon app, so Refunzo's `LWA_CLIENT_ID`/`SECRET` can refresh the tokens eStore Factory sends. If AUS or GBR were ever a separate Amazon app, their tokens would fail to refresh and show "Needs reconnecting".
- **Redis keys:** the last billing state and the set of paused people are in Redis, under `refunds:esf:`. Commission usage already sent is tracked under `refunds:state:esf:usage-*`.
