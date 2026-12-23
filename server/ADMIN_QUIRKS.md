# ADMIN-QUIRKS — eStore.Refunds.Backend (the admin back office) ported into this server

Same policy as QUIRKS.md: port the .NET behaviour, flag every bug or surprise, decide fixes consciously. Each item has a `// ADMIN-QUIRK` note (or `ADMIN_QUIRKS n`)
at the code site under `src/admin/`. Source refs are in `eStore.Refunds.Backend/` (the .NET admin tool, same database as the customer app).

Decisions taken (2026-11-18): admins sign in on their own door `/admin` with their own session; **every admin endpoint needs an admin session**.
2026-11-19: all items below are fixed, including the per-client permissions (19).

Legend: ✔ fixed on purpose (differs from .NET) · ◻ kept as in .NET (flagged)

## Sign-in and security
1. ✔ `PerformLogin` never checked `IsActive`, so a deactivated admin could still sign in. Now only active accounts can (`backendPersonsRepository.ts`).
2. ✔ **fixed 2026-11-19**: saving token access brings a soft-deleted (admin, token) row back to life with the new value (the .NET updated it but left it inactive, so the grant silently did nothing).
3. ✔ Almost no admin endpoint checked the session (all clients, cards, shipment files, flipping a client's status were open to anyone). Now every route calls `requireAdmin` first (401), tested for every route (`test/admin/routeCoverage.test.ts`). The .NET also read the session under two different keys.
4. ✔ `update/profile` took the id from the request body: any admin could rewrite another admin's name / e-mail. Now it always changes the signed-in account.
5. ✔ State-changing GETs (highlight, archive / unarchive, dismiss) are POST, and the password check no longer travels in the URL (`password/correct` is a POST body).
6. ✔ **fixed 2026-11-19**: forgot-password answers the same for every e-mail (only a real active account gets a code), so it no longer reveals which admin e-mails exist. Rate-limited; a code dies after 5 wrong tries; admin and customer codes are separate.
7. ✔ Admin passwords were reversible (AES, fixed key, no salt): now argon2id (`BackendPersons.PasswordHash`, `npm run rehash:passwords`); new passwords must pass the same strength rule as the customer app.
17. ✔ `client/token` and `backend/persons` feed only the token-access page; now IsAdmin only (403 for other admin users).

## Tickets and notifications
8. ✔ Changing a ticket's colour e-mailed the client every time. It no longer sends any e-mail.
9. ✔ The ticket e-mail put ticket text into the HTML unescaped, was fire-and-forget, and had no on/off switch. Now escaped, awaited (a failure is logged, never thrown) and gated by `IS_EMAIL_SEND` + `EMAIL_TOGGLE_SendEmailForTicket`. It goes to the client with a "View Ticket" link, as in .NET.
10. ✔ **fixed 2026-11-19**: ticket lists keep tickets of deactivated clients, a NULL `IsArchivedByAdmin` counts as not archived (it was in neither list), and each admin sees the tickets of the clients they may see (19).
11. ✔ **fixed 2026-11-19**: an admin-opened ticket tells the client "A new ticket with this number was opened for you by our support team." (it said "created / updated by customer").
12. ✔ Creating a ticket for a missing / unknown / inactive client, or replying to an unknown ticket, used to store orphan rows. Now a 400.
16. ✔ `update/persons` stamped `ModifiedBy` with the client's own id; it is now the admin. `IsClient` must be 1, 2 or 3.
18. ✔ **fixed 2026-11-19**: a merchant without a seller name is shown as its partner id alone (it read " (partnerId)"), in notifications and the merchant pick list.

## Pick lists and grids
13. ✔ **fixed 2026-11-19**: the client pick list of a non-admin user offers only active clients (IsClient 1) among their grants (the .NET `s.IsActive = true` assignment also listed inactive persons and non-clients).
14. ✔ **fixed 2026-11-19**: the token overview (`client/token`) lists active tokens of active clients only.
15. ✔ **fixed 2026-11-19**: the persons grid builds Last4Digits from active cards with real digits only (no empty parts).
19. ✔ **fixed 2026-11-19 — per-client permissions are enforced on the data.** A user without IsAdmin sees and changes only the merchants granted to them (and their clients): every grid, the dashboard, tickets, notifications, persons, cards, downloads and updates (`src/admin/scope.ts`). A row of another client behaves exactly like a row that does not exist (empty list, quiet no-op, 404 on downloads). IsAdmin still sees everything. Tested in `test/admin/scope.test.ts`.
20. ✔ **fixed 2026-11-19**: the case status must be Open, Pending or Resolved (400 otherwise); the "resolved" text shows the amount with 2 decimals and the currency ("You got 12.50 USD refund."; Fees rows have no currency); the shipment texts all say "Shipment Id".
21. ✔ Shipment files were matched by `ShipmentId` alone, so two clients with the same id saw each other's invoices / BOLs; they are matched by client too, and the document bytes are no longer loaded for the list.
22. ✔ **fixed 2026-11-19**: shipment update / highlight / delete require the merchant (`personTokenId`, 400 without), so a ShipmentId shared by two clients can no longer hit the wrong one.
23. ✔ Downloading an unknown shipment file answered 200 with an empty unnamed file; now 404.
27. ✔ **changed 2026-12-22 — the seven reconciliation lists are paged by MySQL** (Shipments, Lost, Disposed, Missing, Damaged, Underpaid, Fees; `src/grids/sqlPaged.ts`). They used to load every active row of every client on each request (the default view is "All Clients") and search / sort / page in Node: on big tables a page took minutes, held DB connections and blocked every other admin request. Now a page is three small queries (both counts; the page's Ids with `LIMIT`; those rows), with an optimizer hint that keeps MySQL off `ix_active_saved` (for "All Clients" it chose that index and then read every row one by one: seconds on a million rows; a missing index only gives a warning); the client / merchant pre-filter, permissions (19), hidden data-only accounts, search, column filters and sort run in SQL, and the uploaded files / seller-central URL are read for the shown rows only. These lists are no longer in the 30-minute cache (the daily import invalidated it on almost every click anyway). A request without `page` still gets the old whole list. `test/admin/sqlPaged.test.ts` proves the pages equal the old in-memory pages over hundreds of queries per list. **Accepted differences** (decided 2026-12-22): text sorts by the MySQL collation (`utf8mb4_0900_as_ci`) instead of the browser's `localeCompare`, so texts that differ only by case keep Id order (the browser put lower case first) and punctuation / non-ASCII text can order differently; numbers of 1e15 and more are searched as MySQL writes them (`1e15`); a shipment's file names longer than `group_concat_max_len` (1024) are cut for search / sort only.

## Dashboard
24. ✔ **fixed 2026-11-19**: a `PersonTokenId` without a `PersonId` means that merchant (it meant everybody); a non-admin user's "all" is the sum of their granted merchants (19).
25. ✔ The chart's month points counted whole months even when the range started / ended inside one; like the customer dashboard (QUIRKS 19) they count only saves inside the chosen days. **Changed 2026-12-23:** the shared date range of QUIRKS 19 ("All time" by default; Open Cases always every open case). The reconciliation lists filter on the day each claim happened (`claimInWindow`, an undated claim always stays); Lost Inventory, Fees, Persons and Payments have no date and no picker; Notifications and Tickets the day they were made. `AverageSuccessRatio` was never set by the .NET admin dashboard and its page does not show it: stays 0.
26. ✔ The controller read session key `PersonId`, which the admin login never sets (it set `UserId`); the signed-in admin is checked instead.

## New (not in .NET)
- `GET /admin/api/Authentication/session` (restores the UI after a browser refresh) and `POST .../logout` (really ends the server session).
- Separate cookie `.Refunds.Admin.Session` (path `/admin`) and Redis prefix `refunds:admin-sess:`.
