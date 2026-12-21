-- 013: the raw lines of the ledger summary, ledger detail and reimbursement reports Refunzo downloads (EsfReportSets, EsfReportRows).
--
-- Why: the central fetch, step 2. Refunzo is the one app that fetches these reports from Amazon; eStore Factory (SellerQI) reads the
-- raw lines from here instead of asking Amazon again, and parses them with its own parser, so its numbers stay exactly as today.
-- Written only with ESF_KEEP_REPORT_ROWS=true and only for people linked to eStore Factory (Persons.SfUserId).
-- One set = one downloaded report (header once, then each line unchanged). A new complete set of the same connection and report type
-- becomes 'current' and the previous one is 'replaced' (its lines removed), so a re-run never duplicates. Sets still 'writing' are
-- unfinished downloads and are never read.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that writes these tables (the same way as 011, 012):
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER" "$DB_NAME"' < 013_esf_report_rows.sql
-- Safe while the app runs (new tables only). Safe to re-run (CREATE TABLE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS `EsfReportSets` (
  `Id` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `ReportType` VARCHAR(32) NOT NULL,
  `AmazonReportId` VARCHAR(64) NULL,
  `DocumentId` VARCHAR(255) NULL,
  `RangeFrom` VARCHAR(32) NULL,
  `RangeTo` VARCHAR(32) NULL,
  `Header` TEXT NULL,
  `Status` VARCHAR(16) NOT NULL,
  `RowCount` INT NOT NULL DEFAULT 0,
  `CreatedAt` DATETIME NOT NULL,
  `FinishedAt` DATETIME NULL,
  PRIMARY KEY (`Id`),
  KEY `IX_EsfReportSets_Token_Type_Status` (`PersonTokenId`, `ReportType`, `Status`)
);

CREATE TABLE IF NOT EXISTS `EsfReportRows` (
  `Id` BIGINT NOT NULL AUTO_INCREMENT,
  `SetId` CHAR(36) NOT NULL,
  `Line` MEDIUMTEXT NOT NULL,
  PRIMARY KEY (`Id`),
  KEY `IX_EsfReportRows_Set` (`SetId`, `Id`)
);
