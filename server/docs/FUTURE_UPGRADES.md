# Future upgrades

Ideas that were discussed and deliberately NOT done yet, so the behaviour of the original .NET app stays as it is until the product owner decides. Each entry says what it is, why, what to watch out for, and where in the code.

---

## 1. Make Fee Protector changes reach the back office at once (instead of the next nightly run)

**Status:** not done. Decision needed from the product owner: should staff see customers' dimension changes immediately, or review a daily batch?

### How it works today (same as the original .NET app)
- A customer saves real ("Actual") dimensions for a product, by **Edit + Save** or by uploading the **Fee Protector template CSV**. That writes only the `FeeProtector` table (an `Actual` row beside the `Amazon` row), recalculates the fee and sets *Money Lost* = (Amazon fee - Actual fee) x units sold. The customer sees it in the Fee Protector grid straight away.
- The back-office **Fees Reconciliation** page and the Fees part of the customer Dashboard's *Expected Refund* read a **different table, `BackendFees`**. Only **step 10 of the nightly pipeline** fills it (`src/workers/tokenPipeline.ts` -> `BackendFeesRepository.fetchAndStoreData`, `src/repositories/backendFeesRepository.ts`): for every product that has an Actual row it writes charged fee, actual fee, difference and expected amount (= difference x units sold).
- So after an upload, staff and the Dashboard only see it after the next daily run. Nothing is filed with Amazon automatically; staff claim on Amazon themselves and then record the Case Id / status / reimbursed amount on the back-office page (the customer is notified and the case appears on their Cases page).

### Proposed change
Right after an upload or Save, compute the `BackendFees` rows for the **products that changed**, in the background, and keep the nightly step as a safety net.

Points to do properly (do NOT just call `fetchAndStoreData(token)` once):
1. **Only the changed products.** `fetchAndStoreData` walks the customer's whole account; a seller with thousands of products would make every upload slow.
2. **Each product's own seller account and region.** `fetchAndStoreData(token)` writes `token.region` / `token.id` into every row it inserts. That is harmless in the nightly run (one run per account, same quirk as the .NET) but wrong when one customer has many seller accounts and the call is made once. Use the Amazon row's own `personTokenId` / `region`.
3. **Background, not in the request.** The upload should answer at once; the back-office rows are written just after (a BullMQ job or a fire-and-forget call that logs its errors).
4. **No extra e-mails.** `saveEditedRow` already notifies staff when a value changed (`backendNotifications.insertNotification`); the CSV upload sends none - keep it that way unless asked.
5. Keep the cache in step: writes go through `CommonRepository`, so the 30-minute list cache (`src/cache`) invalidates by itself.
6. Record it in `QUIRKS.md` as a deliberate departure from the original.

### Consequences to accept
- The Dashboard's Fees figure moves right after an upload (it used to move the next day).
- Staff may see an in-between number if a customer edits the same product several times (the nightly run avoided that by running once).

### Tests to write
Upload a CSV, then read the back-office Fees grid without running the worker; Save through the dialog; two seller accounts for one customer (each row keeps its own account); a product with 0 units sold; an upload that fails half-way; the nightly step still gives the same rows afterwards (idempotent).

---

## 2. Template download leaves out products that have no stored listing

**Status:** original behaviour kept. The Fee Protector template (`downloadFeeProtectorTemplate`, `joinedRows(..., 'template')`) uses an INNER JOIN to `ListingItems` on SKU + FnSKU + ASIN, so a product with fees but no listing (the grid shows "--Item name not found--") is not in the CSV. For the local account: 1,979 products in the grid, 1,202 in the file (776 without a listing).
**Idea:** include them (leave the name out) so a seller can bulk-edit every product. A deliberate change from the original; check with the product owner.

## 3. Index migration for the cold first page of All Shipments

**Status:** not done. The first page after a cache miss still takes about 1.3 s (local data) because the SQL scans whole tables: every table has only its primary key (`sql/schema.mysql.sql`).
**Idea:** `sql/migrations/003_grid_indexes.sql` with `(PersonId, IsActive)` on `AllShipments`, `ShipmentItems`, `FeeProtector`, `ListingItems`, `Reports` and the `Backend*` tables, plus `ShipmentId` where joined. Apply only after a row-for-row comparison of every list endpoint before and after (`scripts/grid-baseline.ts`, `scripts/grid-parity.ts`). Data does not change.

## 4. Production Redis checks (the list cache)

**Status:** the cache (`src/cache`, `npm run cache:flush`) was only exercised against a local Redis.
Before going live: enough memory (a big seller's Shipments list is a few hundred KB gzipped), eviction policy `noeviction` (evicting the `refunds:gv:*` counters could keep an entry alive for up to 30 minutes), `REDIS_URL` pointing at the Redis the sessions already use, and a first-page-then-next-page timing check. After any manual SQL change run `npm run cache:flush`.

## 5. Product pictures: the image files must be copied to the server

**Status:** the code is right, the files are missing locally. The database stores only the file name (`ImageUpload\<hash>.jpg`). Node serves the files from `FILE_STORAGE_ROOT` (default `server/storage/imageupload`) at `/app/imageupload/<hash>.jpg`; the migration copied the database only, so that folder does not exist here and the grid shows a grey placeholder.
**To do:** copy the original app's `ImageUpload` folder into `storage/imageupload/` (and into the production `FILE_STORAGE_ROOT`). Nothing else changes. Later idea: serve the pictures from S3/CDN.

## 6. Smaller cleanups

- Remove the classic (non-modern) code paths of `DataGrid`, `ErrorBanner` and `Modal` once nothing renders them (the admin tests still use the classic default).
- A cross-page client data cache (show the last result at once, refresh quietly) - deliberately not done because it can show stale numbers.
- Server-side paging for the Access Configuration page (its Save posts every row and its counter needs them, so it needs a different design) and for the Adjust dialog's item grid.
