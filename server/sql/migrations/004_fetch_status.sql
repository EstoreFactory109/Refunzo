-- 004: status tables of the stage-by-stage Amazon fetch (planner / dispatcher / stage queues).
--
-- How to run (by hand, once, on the production database, BEFORE deploying the code that uses them):
--   mysql ... appdb < 004_fetch_status.sql
-- Safe to re-run: every table is created only when missing.

-- one row per daily run: the plan (N, W, K, T and the concurrency per stage group) and, once finished, the outcome
CREATE TABLE IF NOT EXISTS `FetchRuns` (
  `RunDate` DATE NOT NULL,
  `PlanJson` JSON NULL,
  `SummaryJson` JSON NULL,
  `StartedAt` DATETIME NOT NULL,
  `FinishedAt` DATETIME NULL,
  PRIMARY KEY (`RunDate`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;

-- one row per piece of work: a stage of one seller (Chunk splits a stage: one shipment, one group of ASINs, ...)
CREATE TABLE IF NOT EXISTS `FetchTasks` (
  `Id` CHAR(36) NOT NULL,
  `RunDate` DATE NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `PersonId` CHAR(36) NOT NULL,
  `Stage` VARCHAR(40) NOT NULL,
  `Chunk` VARCHAR(64) NOT NULL DEFAULT '',
  `Payload` JSON NULL,
  `Status` VARCHAR(10) NOT NULL DEFAULT 'pending',
  `Attempts` INT NOT NULL DEFAULT 0,
  `NotBefore` DATETIME NULL,
  `StartedAt` DATETIME NULL,
  `FinishedAt` DATETIME NULL,
  `Error` TEXT NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_FetchTasks_Work` (`RunDate`, `PersonTokenId`, `Stage`, `Chunk`),
  KEY `IX_FetchTasks_Status` (`RunDate`, `Status`),
  KEY `IX_FetchTasks_Token` (`PersonTokenId`, `Status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;

-- one row per report a seller needs in a run: requested early, collected once Amazon has built it
CREATE TABLE IF NOT EXISTS `ReportRequests` (
  `Id` CHAR(36) NOT NULL,
  `RunDate` DATE NOT NULL,
  `PersonTokenId` CHAR(36) NOT NULL,
  `ReportType` VARCHAR(40) NOT NULL,
  `ReportId` VARCHAR(100) NULL,
  `ProcessingStatus` VARCHAR(20) NULL,
  `DocumentId` VARCHAR(200) NULL,
  `Attempts` INT NOT NULL DEFAULT 0,
  `RequestedAt` DATETIME NULL,
  `LastCheckedAt` DATETIME NULL,
  `StoredAt` DATETIME NULL,
  `Error` TEXT NULL,
  PRIMARY KEY (`Id`),
  UNIQUE KEY `UX_ReportRequests_Work` (`RunDate`, `PersonTokenId`, `ReportType`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;

-- sellers Amazon refuses on everything (403 on shipments and reports): skipped daily, probed once a week
CREATE TABLE IF NOT EXISTS `SellerAccess` (
  `PersonTokenId` CHAR(36) NOT NULL,
  `Status` VARCHAR(10) NOT NULL,
  `Since` DATETIME NOT NULL,
  `LastCheckedAt` DATETIME NOT NULL,
  `Refusals` INT NOT NULL DEFAULT 0,
  `Note` VARCHAR(500) NULL,
  PRIMARY KEY (`PersonTokenId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;
