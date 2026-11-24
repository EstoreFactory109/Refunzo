-- Admin back office (eStore.Refunds.Backend) in the same server.
-- 1. BackendPersons gets a one-way password hash like Persons (001): run `npm run rehash:passwords` afterwards (it now covers BackendPersons too).
-- 2. BackendPersonsTokensAccess exists in the live SQL Server DB but was not part of the customer port; created here for databases built from the older schema.
ALTER TABLE `BackendPersons` ADD COLUMN `PasswordHash` VARCHAR(255) NULL;

CREATE TABLE IF NOT EXISTS `BackendPersonsTokensAccess` (
  `Id` CHAR(36) NOT NULL,
  `BackendPersonId` CHAR(36) NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `PermissionGranted` TINYINT(1) NOT NULL,
  `IsActive` TINYINT(1) NOT NULL,
  `CreatedBy` CHAR(36) NULL,
  `CreatedOn` DATETIME NULL,
  `ModifiedBy` CHAR(36) NULL,
  `ModifiedOn` DATETIME NULL,
  PRIMARY KEY (`Id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;
