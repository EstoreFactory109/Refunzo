-- 022: what Amazon's API does not say, entered by the seller or the team (reimbursement logic 2026, QUIRKS #64).
--
-- Why:
--   * RemovalProblems: units of a removal order that came back damaged or wrongly graded. Amazon's reports only say a removal shipped,
--     not the condition it arrived in, so the seller reports it. Each row becomes a removal_damaged / removal_grading claim
--     (US: 60 days after delivery; AU: 120 days).
--   * RemovalProblemPhotos: the seller's photos of those units (units, box, shipping label), which Amazon asks for on the case. One row per
--     file, tied to the order line (order + FNSKU); JPEG, PNG or PDF, at most 10 MB each and 10 per line (RemovalProblemsRepository).
--   * BackendShipments.EligibleCheckedOn / EligibleCheckedBy: the day a team member saw "Eligible for investigation" on the shipment's
--     Contents tab in Seller Central (Amazon's start for an inbound claim; not in the API). A ticked shipment is claimable from that day;
--     an unticked one keeps the 14-day fallback.
--   * ProductCosts.IsHazmat: the product is dangerous goods (hazmat), so its fulfillment fee uses Amazon's hazmat rates. NULL = not set,
--     1 = hazmat, 0 = not hazmat. Amazon's fee report does not say.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that uses it (the same way as 016-021):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 022_removal_problems_eligible_hazmat.sql
-- Not re-runnable as a whole (ALTER TABLE ADD COLUMN fails the second time); the CREATE TABLE parts are.

CREATE TABLE IF NOT EXISTS `RemovalProblems` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `Region` VARCHAR(50) NOT NULL,
  `OrderId` VARCHAR(100) NOT NULL,
  `FnSKU` VARCHAR(255) NOT NULL,
  `SKU` VARCHAR(255) NULL,
  `ProblemType` VARCHAR(16) NOT NULL,
  `Units` INT NOT NULL,
  `ReceivedDate` DATETIME NULL,
  `Note` VARCHAR(1000) NULL,
  `ReportedBy` CHAR(36) NULL,
  `ReportedOn` DATETIME NOT NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_RemovalProblems_Line` (`PersonTokenId`, `OrderId`, `FnSKU`, `ProblemType`),
  KEY `IX_RemovalProblems_Person` (`PersonId`)
);

-- Same collation as the production tables (see 005): RemovalProblems is joined with RemovalOrders.
SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BackendShipmentItems' AND COLUMN_NAME = 'SKU';
SET @s = CONCAT('ALTER TABLE `RemovalProblems` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

CREATE TABLE IF NOT EXISTS `RemovalProblemPhotos` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `OrderId` VARCHAR(100) NOT NULL,
  `FnSKU` VARCHAR(255) NOT NULL,
  `OriginalFileName` VARCHAR(255) NOT NULL,
  `ContentType` VARCHAR(100) NOT NULL,
  `DocumentData` LONGBLOB NOT NULL,
  `UploadedBy` CHAR(36) NULL,
  `UploadedOn` DATETIME NOT NULL,
  PRIMARY KEY (`Id`),
  KEY `IX_RemovalProblemPhotos_Line` (`PersonTokenId`, `OrderId`, `FnSKU`)
);
SET @s = CONCAT('ALTER TABLE `RemovalProblemPhotos` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

ALTER TABLE BackendShipments
  ADD EligibleCheckedOn DATETIME NULL,
  ADD EligibleCheckedBy CHAR(36) NULL;

ALTER TABLE ProductCosts
  ADD IsHazmat TINYINT(1) NULL;
