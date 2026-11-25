-- 003: give the production tables the primary keys (and the few indexes) that sql/schema.mysql.sql defines.
--
-- Why: production was created WITHOUT any primary key. An `UPDATE ... WHERE Id = ?` then scans the whole table and locks every
-- row it examines until the transaction commits (FeeProtector: ~285,000 rows), so concurrent sellers block each other and fail with
-- ER_LOCK_WAIT_TIMEOUT (1205). Reads by Id / PersonId scan the whole table as well.
--
-- How to run (by hand, once, on the production database):
--   1. docker compose stop worker              (no open transaction may be holding a lock on these tables)
--   2. run STEP 1 below: it must return NO rows (a primary key cannot be added over duplicate Ids)
--   3. run STEP 2 (each ALTER rebuilds one table; the big ones take seconds to a minute or two)
--   4. docker compose up -d --no-build worker
-- Safe to re-run? No: an ALTER fails with "Multiple primary key defined" once its key exists; skip the tables already done.

USE appdb;

-- ===== STEP 1: duplicate Ids (expected: empty result) ==========================================================================
SELECT 'AllShipments' AS tbl, Id, COUNT(*) c FROM AllShipments GROUP BY Id HAVING c > 1
UNION ALL SELECT 'AmazonRegions', Id, COUNT(*) FROM AmazonRegions GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendDamagedInventory', Id, COUNT(*) FROM BackendDamagedInventory GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendDisposedInventory', Id, COUNT(*) FROM BackendDisposedInventory GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendFees', Id, COUNT(*) FROM BackendFees GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendLostInventory', Id, COUNT(*) FROM BackendLostInventory GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendMissingInventory', Id, COUNT(*) FROM BackendMissingInventory GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendNotifications', Id, COUNT(*) FROM BackendNotifications GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendPersons', Id, COUNT(*) FROM BackendPersons GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendPersonsTokensAccess', Id, COUNT(*) FROM BackendPersonsTokensAccess GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendShipmentItems', Id, COUNT(*) FROM BackendShipmentItems GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendShipments', Id, COUNT(*) FROM BackendShipments GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'BackendUnderpaid', Id, COUNT(*) FROM BackendUnderpaid GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'FeeProtector', Id, COUNT(*) FROM FeeProtector GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'ListingItems', Id, COUNT(*) FROM ListingItems GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'Notifications', Id, COUNT(*) FROM Notifications GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'PersonCreditCards', Id, COUNT(*) FROM PersonCreditCards GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'PersonTokens', Id, COUNT(*) FROM PersonTokens GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'Persons', Id, COUNT(*) FROM Persons GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'Reports', Id, COUNT(*) FROM Reports GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'ShipmentAdjustments', Id, COUNT(*) FROM ShipmentAdjustments GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'ShipmentItems', Id, COUNT(*) FROM ShipmentItems GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'ShipmentUploads', Id, COUNT(*) FROM ShipmentUploads GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'TicketDetails', Id, COUNT(*) FROM TicketDetails GROUP BY Id HAVING COUNT(*) > 1
UNION ALL SELECT 'Tickets', Id, COUNT(*) FROM Tickets GROUP BY Id HAVING COUNT(*) > 1;

-- ===== STEP 2: the keys ========================================================================================================
-- the two tables that hurt first (the worker updates them row by row); FeeProtector also gets the index its reads use
ALTER TABLE FeeProtector ADD PRIMARY KEY (Id), ADD INDEX idx_fee_person_asin (PersonId, ASIN(100));
ALTER TABLE BackendShipmentItems ADD PRIMARY KEY (Id);

ALTER TABLE AllShipments ADD PRIMARY KEY (Id);
ALTER TABLE AmazonRegions ADD PRIMARY KEY (Id);
ALTER TABLE BackendDamagedInventory ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendDisposedInventory ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendFees ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendLostInventory ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendMissingInventory ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendNotifications ADD PRIMARY KEY (Id);
ALTER TABLE BackendPersons ADD PRIMARY KEY (Id);
ALTER TABLE BackendPersonsTokensAccess ADD PRIMARY KEY (Id);
ALTER TABLE BackendShipments ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE BackendUnderpaid ADD PRIMARY KEY (Id), ADD INDEX index_casestatus (CaseStatus);
ALTER TABLE ListingItems ADD PRIMARY KEY (Id);
ALTER TABLE Notifications ADD PRIMARY KEY (Id);
ALTER TABLE PersonCreditCards ADD PRIMARY KEY (Id);
ALTER TABLE PersonTokens ADD PRIMARY KEY (Id);
ALTER TABLE Persons ADD PRIMARY KEY (Id);
ALTER TABLE Reports ADD PRIMARY KEY (Id);
ALTER TABLE ShipmentAdjustments ADD PRIMARY KEY (Id);
ALTER TABLE ShipmentItems ADD PRIMARY KEY (Id);
ALTER TABLE ShipmentUploads ADD PRIMARY KEY (Id);
ALTER TABLE TicketDetails ADD PRIMARY KEY (Id);
ALTER TABLE Tickets ADD PRIMARY KEY (Id);   -- UX_Tickets_ReadableTicketId (unique) is left out: check ReadableTicketId for duplicates before adding it
