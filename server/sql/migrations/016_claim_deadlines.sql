-- 016: claim deadlines and valuation on the seven claim tables.
--
-- Why: Amazon now only accepts most claims inside short windows (60 days for warehouse losses, 14-30 days after receipt for inbound
-- shortages, 90 days for fee errors) and pays losses before a sale at the seller's cost. Refunzo kept every claim of the last 12 months with
-- no deadline, so most of what it showed could no longer be filed. These columns let each claim carry its window and its status, and say how
-- its money was valued (src/claims/claimRules.ts, src/claims/valuation.ts).
--
--   EventDate         the day the claim's window counts from, when the import knows it better than claimDates.ts (inbound: first receipt;
--                     lost: the latest lost event). NULL = use claimDates.ts (ledger DateAndTime, ReimbursedDate, the shipment name's date).
--   ClaimableFrom     first day a claim may be filed (Amazon refuses earlier ones)
--   ClaimVerifyAfter  past this day the window is disputed between sources: still listed, marked 'verify'
--   ClaimableUntil    last day a claim may be filed
--   ClaimStatus       not_yet / open / verify / expired / case (NULL until the first daily run stamps it; read as open)
--   ValuationBasis    how ExpectedAmount was valued: cost (the seller's product cost), price (sale price minus fees), amazon_estimate (no cost
--                     entered: Amazon uses its own estimate, no amount shown), fee (fee difference)
--   UnitValue         the value of one unit used for ExpectedAmount
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads these columns (the code selects them):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 016_claim_deadlines.sql
-- Run it outside the daily run (about 9 AM - 4 PM IST). ADD COLUMN of NULL columns is INSTANT in MySQL 8.0.29+ (no table copy).
-- Safe to re-run? No: ADD COLUMN fails once a column exists (check with SHOW COLUMNS FROM BackendLostInventory LIKE 'ClaimStatus').
-- Statuses are filled by the next daily run (stage claimStatus); until then every claim reads as open, which is what Refunzo showed before.

ALTER TABLE `BackendShipments`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendLostInventory`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendDamagedInventory`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendDisposedInventory`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendMissingInventory`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendUnderpaid`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
ALTER TABLE `BackendFees`
  ADD COLUMN `EventDate` DATETIME NULL, ADD COLUMN `ClaimableFrom` DATETIME NULL, ADD COLUMN `ClaimVerifyAfter` DATETIME NULL,
  ADD COLUMN `ClaimableUntil` DATETIME NULL, ADD COLUMN `ClaimStatus` VARCHAR(16) NULL, ADD COLUMN `ValuationBasis` VARCHAR(16) NULL,
  ADD COLUMN `UnitValue` DOUBLE NULL;
