# Golden-vector harness

The `feeharness/` (the .NET `CalculateFees` 2022 fee ladder) was retired with the 2026 rate cards (`src/common/feeRateCards/`, QUIRKS #58).

`guidharness/` writes `test/fixtures/guidOrderGolden.json` (GUIDs sorted by .NET `SqlGuid.CompareTo`, the SQL Server uniqueidentifier order): `cd scripts/golden/guidharness && dotnet run -c Release -- ../../../test/fixtures/guidOrderGolden.json`. Used by `test/db/guidOrder.test.ts` (QUIRK 43).
