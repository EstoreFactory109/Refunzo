-- 007: eStore Factory's id for a person (Persons.SfUserId).
--
-- eStore Factory now signs people up, holds their card and bills Refunzo's commission. When a person opens Refunzo from eStore
-- Factory, eStore Factory pushes them here (POST /internal/v1/accounts) and this column links the two records: the eStore Factory
-- sign-in (cookie esf_at) finds the person by it, and the usage Refunzo reports for the commission names the person by it.
-- NULL for everyone who signed up on Refunzo directly; it is set the first time eStore Factory provisions (or links by e-mail) the person.
--
-- How to run: once, by hand, on the production database (safe while the app runs; the table is small).
-- Safe to re-run? No: ADD COLUMN fails once the column exists.

USE appdb;

ALTER TABLE `Persons`
  ADD COLUMN `SfUserId` VARCHAR(36) NULL,
  ADD UNIQUE KEY `UX_Persons_SfUserId` (`SfUserId`);
