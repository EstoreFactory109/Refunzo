-- The fetch tables (004) were created with the server default collation, while the production tables
-- (PersonTokens etc.) use another one: joining them failed with "Illegal mix of collations".
-- This gives the four fetch tables the collation of PersonTokens.Id, whatever it is on this server.
-- Safe to run more than once; the tables are small, so each ALTER takes seconds.

SELECT COLLATION_NAME INTO @target FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PersonTokens' AND COLUMN_NAME = 'Id';

SET @s = CONCAT('ALTER TABLE `FetchRuns` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = CONCAT('ALTER TABLE `FetchTasks` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = CONCAT('ALTER TABLE `ReportRequests` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = CONCAT('ALTER TABLE `SellerAccess` CONVERT TO CHARACTER SET utf8mb4 COLLATE ', @target);
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- check: every row should show the same collation
SELECT TABLE_NAME, TABLE_COLLATION FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('PersonTokens', 'FetchRuns', 'FetchTasks', 'ReportRequests', 'SellerAccess');
