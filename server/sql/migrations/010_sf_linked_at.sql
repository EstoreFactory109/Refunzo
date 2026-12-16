-- 010: when eStore Factory took a person over (Persons.SfLinkedAt).
--
-- Why: existing Refunzo customers are moved to eStore Factory (SellerQI's script linkRefunzoAccounts.js calls
-- POST /internal/v1/accounts/link), and eStore Factory then bills their commission. Reports made BEFORE the move were already
-- billed by the Refunzo team, so the usage push (src/esf/usage.ts) only sends reports made at or after this time.
-- Set by /accounts/link and when eStore Factory creates or links a person (POST /internal/v1/accounts).
-- NULL on people linked before this column existed: all their reports are sent, as before.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads the column (the same way as 009:
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER"' < 010_sf_linked_at.sql
-- Safe while the app runs (small table). Safe to re-run? No: ADD COLUMN fails once the column exists.

USE appdb;

ALTER TABLE `Persons`
  ADD COLUMN `SfLinkedAt` DATETIME NULL;
