-- 009: which Amazon client made each seller's refresh token (PersonTokens.CredentialSet).
--
-- Why: eStore Factory now pushes Seller Central tokens made by SellerQI. Its existing clients' tokens were made with SellerQI's original
-- SP-API client, and a refresh token can only be renewed with the client that made it. New connections everywhere use Refunzo's own client.
--   'refunzo'      = Refunzo's own client (LWA_CLIENT_ID): every token made in Refunzo, and those eStore Factory pushes marked new.
--   'sellerqi-old' = SellerQI's original client (SELLERQI_OLD_LWA_CLIENT_ID): tokens eStore Factory pushes marked old.
-- Every row that exists today was made with Refunzo's own client, so the default is right for all of them.
--
-- How to run: once, by hand, on the production database, BEFORE deploying the code that reads the column (the same way as 008:
--   docker run --rm -i --env-file .env.production mysql:8.0 sh -c 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h"$DB_HOST" -P"${DB_PORT:-3306}" -u"$DB_USER"' < 009_token_credential_set.sql
-- Safe while the app runs (small table). Safe to re-run? No: ADD COLUMN fails once the column exists.

USE appdb;

ALTER TABLE `PersonTokens`
  ADD COLUMN `CredentialSet` VARCHAR(16) NOT NULL DEFAULT 'refunzo';
