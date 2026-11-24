# Golden-vector harness

`feeharness/` wraps the **verbatim** .NET `CalculateFees` method (copied from `FeeProtectorDatabase.cs:656-992`, only `private` -> `static`)
and writes `test/fixtures/calculateFees.golden.json` as `[region, longest, median, shortest, weight, category, result]` rows.

Regenerate (needs the .NET 8 SDK): `cd scripts/golden/feeharness && dotnet run -c Release -- ../../../test/fixtures/calculateFees.golden.json`

The vitest `test/common/calculateFees.test.ts` asserts the TS port returns bit-identical doubles for every row.
If the C# method ever changes, re-copy it into `Program.cs` and regenerate.

`guidharness/` writes `test/fixtures/guidOrderGolden.json` (GUIDs sorted by .NET `SqlGuid.CompareTo`, the SQL Server uniqueidentifier order): `cd scripts/golden/guidharness && dotnet run -c Release -- ../../../test/fixtures/guidOrderGolden.json`. Used by `test/db/guidOrder.test.ts` (QUIRK 43).
