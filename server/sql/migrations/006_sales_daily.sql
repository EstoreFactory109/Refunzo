-- Sales numbers from Amazon's All Orders report: units sold per seller connection, UTC day and ASIN.
-- A fetched day always has a marker row with Asin = '' (Units 0), so "fetched, nothing sold" differs from "not fetched yet".
-- The 12-month sum per ASIN is written into FeeProtector.UnitsSold, as the per-product orderMetrics step did.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS `SalesDaily` (
  `PersonTokenId` CHAR(36) NOT NULL,
  `Day` DATE NOT NULL,
  `Asin` VARCHAR(20) NOT NULL,
  `Units` INT NOT NULL,
  PRIMARY KEY (`PersonTokenId`, `Day`, `Asin`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the collation of PersonTokens.Id on this server (production differs from a fresh schema), as in 005
SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PersonTokens' AND COLUMN_NAME = 'Id';
SET @s = CONCAT('ALTER TABLE `SalesDaily` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SELECT TABLE_NAME, TABLE_COLLATION FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('PersonTokens', 'SalesDaily');
