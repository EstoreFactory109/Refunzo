-- 008: the indexes the pages read by, so a page no longer scans whole tables.
--
-- Why: apart from their primary keys the tables have (almost) no index. Every list, the dashboards and the session check filter by
-- PersonId / PersonTokenId / IsActive / ShipmentId / ShipmentItemId / TicketId ..., so each request reads every row of the table, for
-- every client at once (the shipments list also runs two correlated sub-queries per row that scan BackendShipments and ShipmentAdjustments).
--
-- What it changes: ONLY indexes. No row, column or value is touched; a query returns exactly the same rows with or without them (a
-- prefix index such as ShipmentId(64) only narrows the search: MySQL still compares the full value).
--
-- How to run (by hand, once, on the production database, during the day - NOT while the nightly worker run is busy). The pipeline never runs
-- migrations (docs/CICD.md) and the image has no mysql client, so on the deploy host, in the server folder (/opt/refunds/server), with this file copied there:
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER"' < 008_page_indexes.sql
--   (each ADD INDEX is ONLINE: ALGORITHM=INPLACE, LOCK=NONE - the app keeps reading and writing meanwhile)
-- Then check the last SELECT of the output: 41 indexes listed. No cache flush is needed: no data changes, so every cached list stays right.
-- Order with the code deploy does not matter: the code gives the same answers with or without the indexes, only slower without them.
-- Safe to re-run? Yes: an index that already exists (by name) is skipped.
-- Time: seconds per small table; the big ones (FeeProtector, ShipmentItems, ListingItems, Backend*) a minute or two each.
-- Undo: DROP INDEX <name> ON <table> for the names below (nothing else to undo).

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

-- ---- the seven case tables: dashboards (customer + back office), Cases grid, back-office reconciliation lists
CALL refunds_add_index('BackendShipments',         'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendShipments',         'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendShipments',         'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendShipments',         'ix_person_shipment',     'PersonId, ShipmentId(64)');
CALL refunds_add_index('BackendLostInventory',     'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendLostInventory',     'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendLostInventory',     'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDamagedInventory',  'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDamagedInventory',  'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDamagedInventory',  'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDisposedInventory', 'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDisposedInventory', 'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendDisposedInventory', 'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendMissingInventory',  'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendMissingInventory',  'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendMissingInventory',  'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendUnderpaid',         'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendUnderpaid',         'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendUnderpaid',         'ix_active_saved',        'IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendFees',              'ix_person_active_saved', 'PersonId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendFees',              'ix_token_active_saved',  'PersonTokenId, IsActive, CaseLastSavedOn');
CALL refunds_add_index('BackendFees',              'ix_active_saved',        'IsActive, CaseLastSavedOn');

-- ---- shipments list, shipment details, adjust dialog, uploaded files
CALL refunds_add_index('AllShipments',        'ix_person_active_shipment', 'PersonId, IsActive, ShipmentId(64)');
CALL refunds_add_index('ShipmentItems',       'ix_person_shipment_active', 'PersonId, ShipmentId(64), IsActive');
CALL refunds_add_index('ShipmentAdjustments', 'ix_item_active_modified',   'ShipmentItemId, IsActive, ModifiedOn');
CALL refunds_add_index('ShipmentUploads',     'ix_allshipment_active',     'AllShipmentId, IsActive');
CALL refunds_add_index('ShipmentUploads',     'ix_shipment_active',        'ShipmentId(64), IsActive');

-- ---- Fee Protector grid + template (idx_fee_person_asin is the index migration 003 already added on production)
CALL refunds_add_index('FeeProtector', 'idx_fee_person_asin',    'PersonId, ASIN(100)');
CALL refunds_add_index('ListingItems', 'ix_person_fnsku_asin',   'PersonId, FnSKU(64), ASIN(16)');
CALL refunds_add_index('ListingItems', 'ix_person_shipment',     'PersonId, ShipmentId(64)');

-- ---- reports, notifications, tickets
CALL refunds_add_index('Reports',              'ix_person_active',            'PersonId, IsActive');
CALL refunds_add_index('Reports',              'ix_token_active',             'PersonTokenId, IsActive');
CALL refunds_add_index('Notifications',        'ix_person_active_dismissed',  'PersonId, IsActive, IsDismissed');
CALL refunds_add_index('BackendNotifications', 'ix_active_dismissed_date',    'IsActive, IsDismissed, NotificationDate');
CALL refunds_add_index('Tickets',              'ix_person_active',            'PersonId, IsActive');
CALL refunds_add_index('Tickets',              'ix_active_archived_created',  'IsActive, IsArchivedByAdmin, CreatedOn');
CALL refunds_add_index('TicketDetails',        'ix_ticket_active_created',    'TicketId, IsActive, CreatedOn');

-- ---- people: session check, sign-in, cards, back-office access rights (read on every request of a non-admin user)
CALL refunds_add_index('PersonTokens',               'ix_person_active',  'PersonId, IsActive');
CALL refunds_add_index('PersonCreditCards',          'ix_person_active',  'PersonId, IsActive');
CALL refunds_add_index('Persons',                    'ix_email',          'Email');
CALL refunds_add_index('BackendPersonsTokensAccess', 'ix_backend_active', 'BackendPersonId, IsActive');

DROP PROCEDURE refunds_add_index;

-- ---- check: every index of this file
SELECT table_name, index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns
FROM information_schema.statistics
WHERE table_schema = DATABASE() AND (index_name LIKE 'ix\_%' OR index_name = 'idx_fee_person_asin')
GROUP BY table_name, index_name
ORDER BY table_name, index_name;
