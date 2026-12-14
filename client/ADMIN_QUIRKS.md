# ADMIN client — what differs from the Blazor back office (eStore.Refunds.Backend/Client)

> 2026-12-14: both apps now use Bid-Bison's UI (Metronic 8 / Bootstrap 5 + antd 5 + Highcharts, dark only, 90% zoom, <1024px desktop gate). The spec and the Refunzo mapping are in `docs/BIDBISON_UI_SPEC.md`; Refunzo's component styles are `src/app/theme/refunzo.css`. `src/styles/*` (ui.css, Bootstrap 4, Blazorise) and Chart.js are gone. Behaviour, texts and API calls are unchanged.

The admin UI lives in `src/admin/` and is part of the same app and build: pages under `/admin` (see `src/root.tsx`). It reuses the customer app's `DataGrid`, `Modal`,
`Spinner`, `ErrorBanner` and helper modules; it has its own API client (`/admin/api`), session, layout and stylesheet (a page loads only its own side's CSS).
Legend: ✔ fixed on purpose · ◻ kept as in Blazor. Server-side items are in `server/ADMIN_QUIRKS.md`.

## Session and sign-in
- ✔ The session lived in memory only: a browser refresh signed the admin out. It is restored from `GET /admin/api/Authentication/session` on start (a spinner shows until it answers).
- ✔ "Logout" only forgot the client state; it now ends the SERVER session (`POST Authentication/logout`) first.
- ✔ A wrong password showed nothing; it now says "Invalid e-mail or password." A 429 / server error shows a message and stops the spinner.
- ✔ The pages checked the login themselves and still loaded data; the layout shell now sends anyone not signed in to the sign-in page before any page starts (nothing is requested).
- ✔ A 401 from any call clears the session (the page goes to the sign-in page).
- ✔ Forgot / reset password: the e-mail is URL-encoded in the route, the OTP is a six-digit string ("012345" works), the password rule is the server's, 429 / 400 answers are shown; the forgot call is a POST with the e-mail in the body.
- By design (not a bug, 2026-11-19): no "remember me"; the session ends after the idle timeout like the customer one (`rememberMe` is always false, as in Blazor).

## Pages
- ✔ **2026-11-19**: the server now limits every admin call to the granted clients (server ADMIN_QUIRKS 19); a user with no grant sees "No clients are assigned to you yet" instead of empty pick lists.
- ✔ **2026-11-19**: the reset-password page says "If this e-mail has an account, a code was sent to it." (the server gives the same answer for every e-mail, server ADMIN_QUIRKS 6).
- ✔ Dashboard: requests the figures once the pick lists are known (Blazor fired several requests from timers); a failed request keeps the old numbers and shows a message; an odd answer shows zeros. Kept: the currency symbol logic, the 9-month default range, aspect ratio 5.
- ✔ The seven reconciliation pages (Shipments, Lost, Disposed, Missing, Damaged, Underpaid, Fees) are one component (`ReconciliationPage`) with a per-page column list. Filtering by client / merchant stays in the browser. "Cancel" now discards what was typed (the Blazor row kept it). Save / colour / delete failures show a message.
- ✔ Non-admin users no longer see everybody's rows by default: with no valid selection they start on their first allowed client (admins get "All Clients").
- ✔ Shipments: a ShipmentId is not unique across clients, so rows are keyed by merchant + shipment and the merchant id travels with every update / highlight / delete (see server ADMIN_QUIRKS 22).
- By design (2026-11-19): the Fees page has no Currency column because `BackendFees` has no currency in the database.
- ✔ Tickets / EditTickets: no GET for a new ticket; the create form needs a client (the server refuses an unknown one); "Remove" clears the file name too; errors are shown instead of only logged. ✔ **2026-11-19**: the colour select of the ticket lists (commented out in Blazor) is back with row colours; a refused change shows a message and reloads.
- ✔ **2026-11-19**: Persons is titled "Persons" (was "PersonsViewModel Details"); a refused status change puts the old status back and says so.
- ✔ Access Configuration: IsAdmin only (the menu hid it, but the page opened for anyone), no crash when there are no back-office users, the column called "Merchant Email" over the Region value is now "Region", a save says "Configuration saved." or why it failed.
- ✔ Profile: the header name follows a saved name change.
- ✔ Notifications / Payments / Persons: load failures show a message and the spinner stops.
- ✔ The "please do not refresh the browser" banner and the dead `login.html` modal are gone (a refresh no longer loses the session). The alerts / messages dropdowns that were commented out in Blazor are not ported.

## Styles
- ✔ `src/admin/styles/admin-original.css` is the Blazor `app.css` of the back office with one missing semicolon fixed (the `@import` of open-iconic is in `index.html`). It forces white text on every link and the body, so `main.tsx` loads it only on `/admin` pages (and the customer CSS only on the others).
- ✔ **2026-11-19**: Stripe and the Google tag are added by `src/thirdParty.ts` on customer pages only; admin pages load neither (they used to sit in the shared `index.html`).

## UI redesign (2026-11-19)
The back office was restyled (the Blazor look was dark but plain). Behaviour, routes, API calls and permissions are unchanged; only look and interaction. The customer app got the same look later the same day (see QUIRKS.md).
- ✔ Look: `src/styles/ui.css` (shared with the customer app, loaded last by `src/styles/admin.css` and `customer.css`, scoped to `body.ux`; it was `admin/styles/admin-ui.css` / `.adm` first): dark tokens, one red accent, **no gradients**, soft shadows, light animations (all switched off under `prefers-reduced-motion`).
- ✔ Layout: `AdminLayout.tsx` has a sectioned, collapsible sidebar (the choice is remembered in `localStorage`; a drawer under 992 px), a top bar with breadcrumb and user menu, an animated page area. The menu items keep their original order inside each section (Overview, Clients, Reconciliation, Administration).
- ✔ Shared components in `src/ui/` (SearchableSelect, PageHeader, StatCard + count-up, Chip, ColorDots, AuthCard, Logo, Skeleton, EmptyState) and a modern look of `components/DataGrid.tsx` / `Modal.tsx` / `ErrorBanner.tsx`, switched on by `UiVariantContext` (provided by `AdminShell`; the customer app has no provider, so it stays "classic").
- ✔ Dropdowns with a search box: client and merchant (every grid page and the dashboard), the ticket client and the access-page person.
- ✔ Tables: one search box over all columns (the Action column is not searched) + a Filters button that reveals the per-column filters (with a count badge), sticky header, tinted row highlight with a coloured edge instead of full-saturation rows, pinned Action column, 10 rows per page to start (the Blazor pages: 5), a numbered pager.
- ✔ Row actions are a **three-dots menu** (`src/ui/ActionMenu.tsx`) on every page that had an Action column: reconciliation pages (Edit, Delete, Colour), Customer Queries (View/Update, Archive / Make Active, Colour), Notifications (Delete, Colour), Persons (Set Active / Partially Inactive / Inactive, with a Status chip column added so the current status stays visible). The menu is rendered into `<body>` (the grid scrolls sideways), aligns to the dots, flips upwards near the screen bottom, and has keyboard support. While a reconciliation row is being edited the dots are replaced by Save / Cancel icon buttons.
- ✔ The row colour picker is four dots (same four values, same API), now inside the three-dots menu.
- ✔ Dashboard KPI icons are plain red icons, no coloured boxes, one colour; the expected-refund breakdown opens below its card.
- ✔ The sign-in / forgot / reset pages are one centred card (`AuthCard`); the sign-in button says "Sign in" and "Forgot password?" is spelled that way.
- ✔ Dates stay native `<input type="date">` (dark colour scheme); the Blazorise date picker, checkbox and file input look-alikes were dropped in favour of the new styles.
- ✔ Bug found on the way: `index.html` linked Font Awesome / open-iconic as `/app/vendor/...`, which Vite's dev server turned into `/app/app/vendor/...`, so no icon loaded in `npm run dev` (the production build was fine). The links are now public-root paths (`/vendor/...`).
- Not done: `admin-original.css` still contains the superseded Blazor rules (they are overridden, not deleted); the customer side already dropped its original stylesheet.
