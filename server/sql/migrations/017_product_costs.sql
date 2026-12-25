-- 017: the seller's cost of each product (ProductCosts).
--
-- Why: since 31 March 2025 Amazon pays units lost or damaged before a customer order (inbound, warehouse lost / damaged, disposed, missing)
-- at the seller's manufacturing cost, not at sale price minus fees. Amazon does not expose that cost through its API, so the seller types it
-- in on the Product costs page (or uploads a CSV). Claims for those units are valued at this cost; without a cost they carry no amount
-- ("Amazon's estimate").
-- One row per seller connection and SKU. Cost is per unit, in the connection's currency. A blank cost is stored as NULL.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads it (the same way as 013, 016):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 017_product_costs.sql
-- Safe while the app runs (new table only). Safe to re-run (CREATE TABLE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS `ProductCosts` (
  `Id` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `Region` VARCHAR(50) NOT NULL,
  `SKU` VARCHAR(255) NOT NULL,
  `FnSKU` VARCHAR(255) NULL,
  `ASIN` VARCHAR(255) NULL,
  `Cost` DOUBLE NULL,
  `Currency` VARCHAR(50) NULL,
  `CreatedOn` DATETIME NOT NULL,
  `ModifiedOn` DATETIME NOT NULL,
  `ModifiedBy` CHAR(36) NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_ProductCosts_Token_SKU` (`PersonTokenId`, `SKU`),
  KEY `IX_ProductCosts_Person` (`PersonId`)
);

-- Same collation as the production tables (see 005): ProductCosts is joined with BackendShipmentItems.
SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BackendShipmentItems' AND COLUMN_NAME = 'SKU';
SET @s = CONCAT('ALTER TABLE `ProductCosts` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
