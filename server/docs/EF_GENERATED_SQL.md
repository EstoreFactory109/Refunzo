# SQL that EF Core 6.0.2 generates for the original LINQ queries

Generated offline (no database needed) by `scripts/golden/efprobe` (`dotnet run`), which compiles the real model classes and view models and prints
`IQueryable.ToQueryString()` for a verbatim copy of each query. Every hand-written SQL statement in `src/repositories` is checked against this.
`!!` marks a query EF cannot translate: in production it throws `InvalidOperationException` when it runs.

Things this file shows that are easy to get wrong:
- `DateTime.Now` inside a query is `GETDATE()` evaluated by the DATABASE server (Azure SQL: UTC), not the app clock.
- `string.IsNullOrWhiteSpace(x) == true` is `x IS NULL OR x = N''`; SQL Server ignores trailing spaces in `=`, so `' '` matches.
- `a + ", " + b` on nullable strings becomes `COALESCE(a, N'') + N', ' + COALESCE(b, N'')`.
- The shipments grid has no `ORDER BY`, no `IsActive` filter and three LEFT JOINs that multiply rows.

```sql
=== CheckIfAccountExists
DECLARE @__ToLower_0 nvarchar(4000) = N'a@b.com';

SELECT [p].[Id], [p].[CountryCode], [p].[CreatedBy], [p].[CreatedOn], [p].[Email], [p].[IsActive], [p].[IsClient], [p].[MobileNumber], [p].[ModifiedBy], [p].[ModifiedOn], [p].[Name], [p].[Password]
FROM [Persons] AS [p]
WHERE LOWER([p].[Email]) = @__ToLower_0

=== PersonsWithoutAnyToken
SELECT [p].[Id], [p].[CountryCode], [p].[CreatedBy], [p].[CreatedOn], [p].[Email], [p].[IsActive], [p].[IsClient], [p].[MobileNumber], [p].[ModifiedBy], [p].[ModifiedOn], [p].[Name], [p].[Password]
FROM [Persons] AS [p]
LEFT JOIN [PersonTokens] AS [p0] ON [p].[Id] = [p0].[PersonId]
WHERE (([p0].[Id] IS NULL) AND ([p].[IsActive] = CAST(1 AS bit))) AND ([p].[IsClient] = 1)

=== PersonsWithoutCreditCards
SELECT [p].[Id], [p].[CountryCode], [p].[CreatedBy], [p].[CreatedOn], [p].[Email], [p].[IsActive], [p].[IsClient], [p].[MobileNumber], [p].[ModifiedBy], [p].[ModifiedOn], [p].[Name], [p].[Password]
FROM [Persons] AS [p]
INNER JOIN [PersonTokens] AS [p0] ON [p].[Id] = [p0].[PersonId]
INNER JOIN [PersonCreditCards] AS [p1] ON [p].[Id] = [p1].[PersonId]
WHERE (([p].[IsActive] = CAST(1 AS bit)) AND ([p0].[IsActive] = CAST(1 AS bit))) AND (([p1].[Last4Digits] IS NULL) OR ([p1].[Last4Digits] = N''))

=== GetAllTokensWithoutError
SELECT [p].[Id], [p].[CreatedBy], [p].[CreatedOn], [p].[IsActive], [p].[IsInError], [p].[LastAccessToken], [p].[ModifiedBy], [p].[ModifiedOn], [p].[PersonId], [p].[RefreshToken], [p].[Region], [p].[SellerName], [p].[SellerPartnerId]
FROM [PersonTokens] AS [p]
INNER JOIN [Persons] AS [p0] ON [p].[PersonId] = [p0].[Id]
WHERE ((([p].[IsActive] = CAST(1 AS bit)) AND ([p].[IsInError] = CAST(0 AS bit))) AND ((DATEDIFF(day, [p].[CreatedOn], GETDATE()) >= 2) OR (DATEDIFF(day, [p].[CreatedOn], GETDATE()) <= -2))) AND ([p0].[IsClient] = 1)
ORDER BY [p].[CreatedOn] DESC

=== GetAllErrorTokensForEmail
!! InvalidOperationException: The LINQ expression 'DbSet<PersonTokens>()

=== GetNewClientTokens
SELECT [p].[Id], [p].[CreatedBy], [p].[CreatedOn], [p].[IsActive], [p].[IsInError], [p].[LastAccessToken], [p].[ModifiedBy], [p].[ModifiedOn], [p].[PersonId], [p].[RefreshToken], [p].[Region], [p].[SellerName], [p].[SellerPartnerId]
FROM [PersonTokens] AS [p]
INNER JOIN [Persons] AS [p0] ON [p].[PersonId] = [p0].[Id]
WHERE ((([p].[IsActive] = CAST(1 AS bit)) AND ([p].[IsInError] = CAST(0 AS bit))) AND ((DATEDIFF(day, [p].[CreatedOn], GETDATE()) <= 1) AND (DATEDIFF(day, [p].[CreatedOn], GETDATE()) >= -1))) AND ([p0].[IsClient] = 1)
ORDER BY [p].[CreatedOn] DESC

=== GetNullSellerPartnerId
SELECT [p0].[SellerPartnerId], [p0].[SellerName], [p].[Name], [p].[Email], [p].[CreatedOn]
FROM [Persons] AS [p]
LEFT JOIN [PersonTokens] AS [p0] ON [p].[Id] = [p0].[PersonId]
WHERE ([p0].[Id] IS NULL) OR ([p0].[SellerPartnerId] IS NULL)
ORDER BY [p].[CreatedOn] DESC

=== UpsertShipments existing
DECLARE @__personId_0 uniqueIdentifier = '11111111-1111-1111-1111-111111111111';

SELECT [a].[ShipmentId]
FROM [AllShipments] AS [a]
WHERE ([a].[PersonId] = @__personId_0) AND ([a].[Region] = N'USA')

=== AllShipments grid
DECLARE @__personId_0 uniqueIdentifier = '11111111-1111-1111-1111-111111111111';

SELECT MAX([a].[Id]) AS [AllShipmentId], COALESCE(MAX([a].[Region]), N'') AS [Region], [a].[PersonTokenId], [a].[ShipmentId], COALESCE(MAX([a].[ShipmentName]), N'') AS [ShipmentName], COALESCE(MAX((COALESCE([a].[FromAddressCity], N'') + N', ') + COALESCE([a].[FromAddressState], N'')), N'') AS [From], COALESCE(MAX([a].[DestinationCentreId]), N'') AS [To], COALESCE(MAX(COALESCE([b].[CaseStatus], N'N/A')), N'') AS [CaseStatus], MAX([a].[HighlightColor]) AS [HighlightColor], COALESCE(SUM(CASE
    WHEN [s0].[Id] IS NULL THEN CASE
        WHEN [s].[Id] IS NULL THEN 0
        ELSE [s].[QuantityShipped]
    END
    ELSE [s0].[AdjustedShipped]
END), 0) AS [ShippedQuantity], COALESCE(SUM(CASE
    WHEN [s0].[Id] IS NULL THEN CASE
        WHEN [s].[Id] IS NULL THEN 0
        ELSE [s].[QuantityReceived]
    END
    ELSE [s0].[AdjustedReceived]
END), 0) AS [ReceivedQuantity], CASE
    WHEN MAX([a].[ShipmentStatus]) = N'CLOSED' THEN COALESCE(SUM(CASE
        WHEN [s0].[Id] IS NULL THEN CASE
            WHEN [s].[Id] IS NULL THEN 0
            ELSE [s].[QuantityShipped]
        END
        ELSE [s0].[AdjustedShipped]
    END), 0) - COALESCE(SUM(CASE
        WHEN [s0].[Id] IS NULL THEN CASE
            WHEN [s].[Id] IS NULL THEN 0
            ELSE [s].[QuantityReceived]
        END
        ELSE [s0].[AdjustedReceived]
    END), 0)
    ELSE -1
END AS [DiscrepancyQuantity]
FROM [AllShipments] AS [a]
LEFT JOIN [ShipmentItems] AS [s] ON (([a].[ShipmentId] = [s].[ShipmentId]) OR (([a].[ShipmentId] IS NULL) AND ([s].[ShipmentId] IS NULL))) AND ([a].[PersonId] = [s].[PersonId])
LEFT JOIN [ShipmentAdjustments] AS [s0] ON ([s].[Id] = [s0].[ShipmentItemId]) AND ([s].[PersonId] = [s0].[PersonId])
LEFT JOIN [BackendShipments] AS [b] ON (([a].[ShipmentId] = [b].[ShipmentId]) OR (([a].[ShipmentId] IS NULL) AND ([b].[ShipmentId] IS NULL))) AND ([a].[PersonId] = [b].[PersonId])
WHERE [a].[PersonId] = @__personId_0
GROUP BY [a].[ShipmentId], [a].[PersonTokenId]

=== Notification grid
DECLARE @__personId_0 uniqueIdentifier = '11111111-1111-1111-1111-111111111111';

SELECT [n].[Id], [n].[PersonId], COALESCE([n].[BackendPersonId], '00000000-0000-0000-0000-000000000000') AS [BackendPersonId], [n].[PersonTokenId], [n].[Region], [b].[Name] AS [BackendPersonName], COALESCE([n].[NotificationId], N'') AS [NotificationId], COALESCE([n].[NotificationMessage], N'') AS [NotificattionMessage], [n].[NotificationDate], [n].[IsDismissed], [n].[HighlightColor]
FROM [Notifications] AS [n]
INNER JOIN [BackendPersons] AS [b] ON [n].[BackendPersonId] = [b].[Id]
WHERE (([n].[PersonId] = @__personId_0) AND ([n].[IsDismissed] = CAST(0 AS bit))) AND ([n].[IsActive] = CAST(1 AS bit))

=== TicketDetails edit
DECLARE @__personId_0 uniqueIdentifier = '11111111-1111-1111-1111-111111111111';

SELECT [t].[Id] AS [TicketDetailsId], CASE
    WHEN [t].[PersonId] IS NULL THEN [b].[Name]
    ELSE [p].[Name]
END AS [MessageFrom], [t].[CreatedOn] AS [MessageTime], COALESCE([t].[TicketConversation], N'') AS [Message], CASE
    WHEN CAST(DATALENGTH([t].[Attachment]) AS int) > 0 THEN CAST(1 AS bit)
    ELSE CAST(0 AS bit)
END AS [IsAttchment], CASE
    WHEN [t].[PersonId] IS NOT NULL THEN CAST(1 AS bit)
    ELSE CAST(0 AS bit)
END AS [IsUser], COALESCE([t].[FileName], N'') AS [FileName]
FROM [TicketDetails] AS [t]
LEFT JOIN [Persons] AS [p] ON [t].[PersonId] = [p].[Id]
LEFT JOIN [BackendPersons] AS [b] ON [t].[BackendPersonId] = [b].[Id]
WHERE ([t].[TicketId] = @__personId_0) AND ([t].[IsActive] = CAST(1 AS bit))
ORDER BY [t].[CreatedOn]
```
