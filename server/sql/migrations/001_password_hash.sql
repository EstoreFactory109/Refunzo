-- Fix #21: one-way password hashes instead of the reversible AES blob.
-- 1. run this, 2. run `npx tsx scripts/rehash-passwords.ts` (hashes every row that still only has the AES blob),
-- 3. when the script reports 0 rows left, remove AES_KEY / AES_IV from the environment (logins no longer need them).
ALTER TABLE `Persons` ADD COLUMN `PasswordHash` VARCHAR(255) NULL;
