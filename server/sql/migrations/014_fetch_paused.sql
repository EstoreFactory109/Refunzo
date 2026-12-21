-- 014: one-time cleanup of existing accounts (Persons.FetchPausedAt, Persons.EsfServedAt).
--
-- Why: the central fetch makes Refunzo fetch for eStore Factory too, so the people nobody uses stop being fetched. Decided once
-- (Dec 2026): a person keeps their daily fetch if Refunzo fetched them successfully in the last 2 days, or eStore Factory serves them
-- (EsfServedAt: their SellerQI user is Pro with a working Seller Central connection, set by POST /internal/v1/accounts/served), or
-- they are data-only. Everyone else gets FetchPausedAt (npm run esf:pause-inactive): not fetched, no weekly summary, no error-token
-- retries. A reconnect (Refunzo's own Amazon connect, or eStore Factory pushing their connection) or the served mark clears it.
-- New people are never paused.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads the columns (the same way as 012):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 014_fetch_paused.sql
-- Safe while the app runs (adds NULL columns, instant on MySQL 8). Safe to re-run: each column is added only when missing.

SET @has = (SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Persons' AND COLUMN_NAME = 'FetchPausedAt');
SET @s = IF(@has = 0, 'ALTER TABLE `Persons` ADD COLUMN `FetchPausedAt` DATETIME NULL', 'SELECT ''FetchPausedAt already there''');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @has = (SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Persons' AND COLUMN_NAME = 'EsfServedAt');
SET @s = IF(@has = 0, 'ALTER TABLE `Persons` ADD COLUMN `EsfServedAt` DATETIME NULL', 'SELECT ''EsfServedAt already there''');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
