-- 018: the seller's removal / disposal orders (RemovalOrders), and what Amazon already paid for each inbound shipment.
--
-- Why:
--   * A disposal the seller asked for (or that Amazon had a right to make) is not claimable. The disposed-inventory check now skips ledger
--     disposals that match one of the seller's own removal or disposal orders, read from GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA.
--     The same rows feed the removal-order claims (units requested, never shipped, cancelled or disposed).
--   * An inbound claim must subtract what Amazon already reimbursed for that shipment (Lost_Inbound / Damaged_Inbound rows of the
--     reimbursements report). Amazon leaves the shipment id out of those rows, so a payment is matched by shipment id, else by case id,
--     else by product (FNSKU) to the latest shipment short of it. GrossAmount is the value of the missing units before that;
--     AmazonPaidUnits / AmazonPaidAmount are the units and money Amazon paid; ExpectedAmount values the units still unpaid.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that uses it (the same way as 016, 017):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 018_removal_orders_inbound_paid.sql
-- Not re-runnable as a whole (ALTER TABLE ADD COLUMN fails the second time); the CREATE TABLE part is.

CREATE TABLE IF NOT EXISTS `RemovalOrders` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `Region` VARCHAR(50) NOT NULL,
  `OrderId` VARCHAR(100) NOT NULL,
  `OrderType` VARCHAR(50) NULL,
  `OrderStatus` VARCHAR(50) NULL,
  `RequestDate` DATETIME NULL,
  `LastUpdatedDate` DATETIME NULL,
  `SKU` VARCHAR(255) NULL,
  `FnSKU` VARCHAR(255) NOT NULL,
  `Disposition` VARCHAR(50) NOT NULL,
  `RequestedQuantity` INT NOT NULL DEFAULT 0,
  `CancelledQuantity` INT NOT NULL DEFAULT 0,
  `DisposedQuantity` INT NOT NULL DEFAULT 0,
  `ShippedQuantity` INT NOT NULL DEFAULT 0,
  `InProcessQuantity` INT NOT NULL DEFAULT 0,
  `RemovalFee` DOUBLE NULL,
  `Currency` VARCHAR(50) NULL,
  `ModifiedOn` DATETIME NOT NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_RemovalOrders_Line` (`PersonTokenId`, `OrderId`, `FnSKU`, `Disposition`),
  KEY `IX_RemovalOrders_Token_FnSKU` (`PersonTokenId`, `FnSKU`)
);

SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BackendShipmentItems' AND COLUMN_NAME = 'SKU';
SET @s = CONCAT('ALTER TABLE `RemovalOrders` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

ALTER TABLE `BackendShipments`
  ADD COLUMN `GrossAmount` DOUBLE NULL,
  ADD COLUMN `AmazonPaidAmount` DOUBLE NULL,
  ADD COLUMN `AmazonPaidUnits` DOUBLE NULL;
