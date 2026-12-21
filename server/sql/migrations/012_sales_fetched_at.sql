-- 012: when each day of SalesDaily was fetched (SalesDaily.FetchedAt, on the day's marker row, Asin = '').
--
-- Why: the central fetch. With ESF_SHARED_ORDERS=shared, Refunzo saves the orders files eStore Factory (SellerQI) already fetched
-- from Amazon. A file must never overwrite a day Refunzo fetched itself AFTER the file was made (order statuses change: cancellations,
-- returns), so each day keeps the time its numbers were fetched, and a file only writes the days older than it
-- (src/workers/stages.ts, useSharedOrderFiles). NULL = fetched before this column existed (treated as older than any file).
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that writes the column (the same way as 011):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 012_sales_fetched_at.sql
-- Safe while the app runs (adds a NULL column, instant on MySQL 8). Safe to re-run: the column is added only when missing.

SET @has = (SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'SalesDaily' AND COLUMN_NAME = 'FetchedAt');
SET @s = IF(@has = 0, 'ALTER TABLE `SalesDaily` ADD COLUMN `FetchedAt` DATETIME NULL', 'SELECT ''FetchedAt already there''');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
