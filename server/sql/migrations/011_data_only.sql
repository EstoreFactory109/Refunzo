-- 011: people Refunzo holds only to fetch their data for eStore Factory (Persons.DataOnly).
--
-- Why: the central fetch. eStore Factory gives every customer a Refunzo account so Refunzo fetches their ledger, reimbursements and
-- shipments, whether or not they use Refunzo. Such a person (DataOnly = 1) is fetched like a client but is not one: no e-mails to them
-- or about them, no commission sent to eStore Factory, not listed as a client. When they start Refunzo from eStore Factory,
-- POST /internal/v1/accounts arrives without dataOnly and clears it (src/esf/accounts.ts), stamping DataOnlyEndedAt: commission is
-- charged only on reimbursements Amazon approved from that moment (ReportsRepository.storeFBAReimbursementsReportData).
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads the column (the same way as 010:
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER"' < 011_data_only.sql
-- Safe while the app runs (small table). Safe to re-run? No: ADD COLUMN fails once the column exists.

USE appdb;

ALTER TABLE `Persons`
  ADD COLUMN `DataOnly` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `DataOnlyEndedAt` DATETIME NULL;
