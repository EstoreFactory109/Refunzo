-- New claim types (reimbursement logic 2026, phase 5): customer returns refunded but never returned, removal orders with missing
-- units, and monthly storage fees charged on inflated dimensions. One claim table for the three, told apart by ClaimType; ClaimKey
-- names the claim within its type (returns: order id + SKU; removals: order id + FNSKU + disposition; storage: FNSKU + month).
CREATE TABLE IF NOT EXISTS `BackendOtherClaims` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `Region` VARCHAR(50) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `ClaimType` VARCHAR(16) NOT NULL,
  `ClaimKey` VARCHAR(255) NOT NULL,
  `SKU` VARCHAR(1000) NOT NULL DEFAULT '',
  `FnSKU` VARCHAR(1000) NOT NULL DEFAULT '',
  `ASIN` VARCHAR(1000) NOT NULL DEFAULT '',
  `OrderId` VARCHAR(255) NULL,
  `Units` DOUBLE NULL,
  `Details` VARCHAR(1000) NULL,
  `HighlightColor` INT NOT NULL DEFAULT 0,
  `ExpectedAmount` DOUBLE NULL,
  `Currency` VARCHAR(50) NULL,
  `ReimbursedAmount` DOUBLE NULL,
  `CaseId` VARCHAR(1000) NULL,
  `CaseStatus` VARCHAR(100) NULL,
  `CaseLastSavedOn` DATETIME(3) NULL,
  `EventDate` DATETIME NULL,
  `ClaimableFrom` DATETIME NULL,
  `ClaimVerifyAfter` DATETIME NULL,
  `ClaimableUntil` DATETIME NULL,
  `ClaimStatus` VARCHAR(16) NULL,
  `ValuationBasis` VARCHAR(16) NULL,
  `UnitValue` DOUBLE NULL,
  `IsActive` TINYINT(1) NOT NULL,
  `CreatedBy` CHAR(36) NULL,
  `CreatedOn` DATETIME NULL,
  `ModifiedBy` CHAR(36) NULL,
  `ModifiedOn` DATETIME NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_BackendOtherClaims_Key` (`PersonTokenId`, `ClaimType`, `ClaimKey`),
  KEY `IX_BackendOtherClaims_Person` (`PersonId`, `IsActive`),
  KEY `ix_active_saved` (`IsActive`, `CaseLastSavedOn`)
);

-- What the returns claim is worked out from, one row per event: a refund (Finances API), a customer return received (customer returns
-- report) or a reimbursement for a customer order (reimbursements report). EventKey makes a re-read of the same event an update.
CREATE TABLE IF NOT EXISTS `ReturnEvents` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `Region` VARCHAR(50) NOT NULL,
  `EventType` VARCHAR(16) NOT NULL,
  `OrderId` VARCHAR(64) NOT NULL,
  `SKU` VARCHAR(255) NOT NULL,
  `EventKey` VARCHAR(128) NOT NULL,
  `FnSKU` VARCHAR(255) NULL,
  `ASIN` VARCHAR(255) NULL,
  `EventDate` DATETIME NULL,
  `Quantity` DOUBLE NOT NULL DEFAULT 0,
  `Amount` DOUBLE NULL,
  `Currency` VARCHAR(50) NULL,
  `Detail` VARCHAR(255) NULL,
  `CreatedOn` DATETIME NOT NULL,
  `ModifiedOn` DATETIME NOT NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_ReturnEvents_Key` (`PersonTokenId`, `EventType`, `OrderId`, `SKU`, `EventKey`),
  KEY `IX_ReturnEvents_Order` (`PersonTokenId`, `OrderId`, `SKU`)
);

-- Same collation as the production tables (see 005): both are matched with BackendShipmentItems / ProductCosts by SKU and FNSKU.
SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BackendShipmentItems' AND COLUMN_NAME = 'SKU';
SET @s = CONCAT('ALTER TABLE `BackendOtherClaims` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = CONCAT('ALTER TABLE `ReturnEvents` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
