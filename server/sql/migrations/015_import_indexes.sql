-- 015: the indexes the daily report imports look up by, so the worker no longer scans whole tables.
--
-- Why: Performance Insights showed the database at 97-99% CPU while the daily run works through the sellers (about 9 AM - 4 PM IST). The worst
-- queries read BackendShipmentItems by PersonId (+ ASIN), and that table had no index besides its primary key (008 left it out), so every call
-- scanned every row (about 330k) to return a handful. The underpaid import now looks its existing rows up by PersonId + ASIN as well.
--
-- What it changes: ONLY indexes. No row, column or value is touched; a query returns exactly the same rows with or without them (ASIN(16) is a
-- prefix index: ASINs are 10 characters, and MySQL still compares the full value).
--
-- How to run: like 008 (by hand, once, on the production database; the pipeline never runs migrations, docs/CICD.md). Run it OUTSIDE the daily
-- run (it is busy from the morning until about 4 PM IST); each ADD INDEX is ONLINE anyway (ALGORITHM=INPLACE, LOCK=NONE). On the deploy host,
-- in the server folder (/opt/refunds/server), with this file copied there:
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER"' < 015_import_indexes.sql
-- Check first that 008 is on production (SHOW INDEX FROM BackendUnderpaid lists ix_person_active_saved); if not, run 008 too.
-- Then check the last SELECT of the output: 2 indexes listed. No cache flush is needed.
-- Order with the code deploy does not matter: the code gives the same answers with or without the indexes, only slower without them.
-- Safe to re-run? Yes: an index that already exists (by name) is skipped.
-- Time: a minute or two per table.
-- Undo: DROP INDEX ix_person_asin_active ON BackendShipmentItems; DROP INDEX ix_person_asin ON BackendUnderpaid;

USE appdb;

DROP PROCEDURE IF EXISTS refunds_add_index;
DELIMITER $$
CREATE PROCEDURE refunds_add_index(IN tbl VARCHAR(64), IN idx VARCHAR(64), IN cols VARCHAR(500))
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = tbl AND index_name = idx) THEN
    SET @ddl = CONCAT('ALTER TABLE `', tbl, '` ADD INDEX `', idx, '` (', cols, '), ALGORITHM=INPLACE, LOCK=NONE');
    PREPARE s FROM @ddl;
    EXECUTE s;
    DEALLOCATE PREPARE s;
    SELECT CONCAT('added   ', tbl, '.', idx) AS result;
  ELSE
    SELECT CONCAT('exists  ', tbl, '.', idx) AS result;
  END IF;
END$$
DELIMITER ;

-- fee import (BackendShipmentItems by person + ASIN, in batches), the lost / underpaid / damaged imports (person + IsActive, person + ASIN IN (...)),
-- and the shipment valuation (person + IsActive: the PersonId prefix)
CALL refunds_add_index('BackendShipmentItems', 'ix_person_asin_active', 'PersonId, ASIN(16), IsActive');
-- underpaid (reimbursements) import: the existing rows of a batch of ASINs
CALL refunds_add_index('BackendUnderpaid',     'ix_person_asin',        'PersonId, ASIN(16)');

DROP PROCEDURE refunds_add_index;

-- ---- check: the indexes of this file
SELECT table_name, index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns
FROM information_schema.statistics
WHERE table_schema = DATABASE()
  AND ((table_name = 'BackendShipmentItems' AND index_name = 'ix_person_asin_active') OR (table_name = 'BackendUnderpaid' AND index_name = 'ix_person_asin'))
GROUP BY table_name, index_name
ORDER BY table_name, index_name;
