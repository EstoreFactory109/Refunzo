# Live-DB schema findings (from the Azure SQL catalog export, 2026-11-18)

Source: `sql/source-export/*.csv` (columns, indexes, foreignkeys, extras, amazon_regions). Password samples are in `.private/` (gitignored).

## Facts
- **30 tables** in the DB. 24 are mapped by the Refunds models. Extras: `BackendPersonsTokensAccess` (Backend project), `IBEXReports/IBEXReportsDocuments/IBEXStrategy/IBEXStrategyDocuments` (no code in this repo uses them), `PersonTokens_bak_20261114` (a manual backup; ignore).
- **No primary keys, no foreign keys, no unique constraints** on any mapped table. The only PKs are on the 4 IBEX tables. The only other index is `index_casestatus` (`CaseStatus`) on the 7 `Backend*` case tables. `Id` uniqueness is enforced only by the app.
- **No defaults, no computed columns, no triggers, no sequences.**
- `Tickets.ReadableTicketId` is a SQL Server **IDENTITY** column (the only one), not a default or computed column.
- **Database collation `SQL_Latin1_General_CP1_CI_AS`**: case-insensitive, accent-sensitive, and trailing spaces are ignored in comparisons. Every text column uses it.
- **Dates**: all `CreatedOn/ModifiedOn/...` columns are `smalldatetime` (minute precision, rounded to the nearest minute on write); `CaseLastSavedOn` is `datetime` (about 3 ms steps).
- `nvarchar` lengths in the export are bytes: characters = `max_length / 2` (`8000` = `nvarchar(4000)`, `-1` = MAX).
- `Persons.Password` / `BackendPersons.Password` are `varbinary(2000)`, and the 5 samples are 96 bytes. They are identical in the first 16 bytes, which is what AES-CBC with a fixed IV and an identical `<string xmlns=...>` prefix produces.

## What this changes in the plan
1. **Collation**: use `utf8mb4_0900_as_ci` for every text column, not `utf8mb4_bin`. SQL-expression queries were case-insensitive, and the `Get(Func)` filters that were ordinal stay ordinal because they run in TS.
2. **Dates**: reproduce `smalldatetime` by rounding to the minute in the repository write path (a PARITY-QUIRK), and store as `DATETIME`. This affects the token-age and 58-minute refresh rules.
3. **Keys**: add a PRIMARY KEY on `Id` in MySQL (a deliberate, documented deviation, since production has none) unless duplicate Ids exist in the data.
4. **`ReadableTicketId`**: `AUTO_INCREMENT UNIQUE` with a re-select after insert, as planned.
5. **Trailing-space comparisons**: MySQL `0900` collations are NO PAD, while SQL Server ignores trailing spaces. Flag as a QUIRK; use a PAD SPACE collation if exact parity is needed.

## Generated artefacts and what the generator found (2026-11-18)
Regenerate with `npm run gen:schema && npm run gen:seed` (needs the C# Models folder at `../eStore.Refunds/eStore.Refunds.Database/Models`).
- **Model vs DB**: the 24 models line up with the DB column-for-column, with two explained exceptions: `BackendPersons.IsAdmin` exists only in the DB (quirk 38), and `PersonTokens.cs` also declares the projection subclass `PersonTokenWithPersonName` (a join DTO, not a table; ported with the repositories).
- **C# nullable but DB NOT NULL** (writing null fails, quirk 39): `FeeProtector.Longest/Median/Shortest/Weight`, `ShipmentItems.Region/ShipmentId`, `Tickets.ReadableTicketId`.
- **MySQL row-size limit**: `PersonCreditCards` (5 x `nvarchar(4000)`) exceeds 65,535 bytes in utf8mb4, so `CardCountry` is `TEXT`; the repository still enforces the original length (quirk 40). No other table needed it.
- Nullable `CreatedBy/CreatedOn/ModifiedBy/ModifiedOn` in the DB while the C# types are non-nullable: kept as in the DB.
