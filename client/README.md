# eStore.Refunds client (React / TypeScript)

Port of the Blazor WebAssembly client (`eStore.Refunds/eStore.Refunds/Client`): 21 pages, same routes under `/app`, same texts, validation and API calls, talking to the Node
server in `../server` (API at `/app/api`, cookie session `.AspNetCore.Session`). The original CSS, images and Font Awesome are reused as they are.

**Theme stylesheets** (Metronic 8 and Font Awesome 5, in `src/app/theme/vendor/`) are imported by `src/main.tsx`, so the build gives them and their fonts content-hashed
names: the web door caches only hashed files under `/app/assets/` for a year (`nginx.conf.template`), and `scripts/check-dist.ts` (run by `npm run build`) fails if a
stylesheet, script or font there has no hash. `vite build` drops the theme rules that no file in `index.html` or `src/` uses (2.2 MB -> about 0.2 MB), so
**write theme classes out in full** (`'badge-light-primary'`, `` `fa ${on ? 'fa-eye-slash' : 'fa-eye'}` ``), never assembled (`` `badge-light-${tone}` ``): an assembled
name is not seen and its rule is dropped. `npm run dev` serves the theme whole, so check such a change with `npm run build && npm run preview`.
Rules and building blocks of the port: `CONVERSION.md`. Every behaviour that was kept although it looks wrong is listed in `QUIRKS.md`.

```bash
npm install
npm run dev          # http://localhost:5173/app/ , /app/api is proxied to $API_URL (default http://localhost:5000)
npm run build        # type check + production build into dist/
npm test             # 174 tests (Vitest + Testing Library, mocked fetch)
```
Production: build, then start the server with `CLIENT_DIST_DIR=../client/dist`; it serves the client under `/app` (index.html for every client route) next to the API.
Optional build-time setting: `VITE_STRIPE_PUBLISHABLE_KEY` (defaults to the publishable key hard-coded in the original).

## Layout
```
src/api/client.ts        HttpClient stand-in (get = GetFromJsonAsync, send = PostAsJsonAsync, post)
src/state/session.tsx    ISessionStorage (in memory, lost on refresh like the original)
src/components/          AuthLayout/AuthShell (sidebar, top bar), DataGrid, Modal, Spinner, LogOff
src/pages/               one file per razor page, tests beside them; readdata/ = grid variant with the original ReadData filter/sort quirks
src/types/wire.ts        generated from the server's view models (npm run gen:types)
```

## Differences from the Blazor client that were unavoidable
Blazorise widgets are replaced by plain Bootstrap 4 markup (date pickers and number/file inputs are native inputs), bootstrap.js/jQuery are not used (dropdowns, tabs, modals run on
React state), row highlight colours use `!important` classes instead of inline styles, and the start-up spinner hack (`closeSpinHome`) is gone.
Not run in a browser against the real server yet: the pages are covered by jsdom tests with a mocked `fetch`.

## Admin back office (`src/admin/`)

The React port of `eStore.Refunds.Backend/Client` is part of THIS app: the same build (`npm run build` -> `dist/`), different routes. Pages under **`/admin`** are the back office
(API `/admin/api`, session cookie `.Refunds.Admin.Session`), everything else is the customer app under `/app`.

- `src/main.tsx` + `src/root.tsx` pick the tree by the URL: `/admin...` -> `AdminApp` (router basename `/admin`, own API client `src/admin/api.ts`, session, layout), otherwise the customer `App`.
- Each side loads only its own stylesheet (dynamic import, separate CSS chunks): the back office CSS makes all text and links white, so the two are never on one page.
- `npm run dev` serves both (`http://localhost:5173/app/` and `/admin/`; both API bases are proxied).
- `npm run gen:types` also writes `src/admin/types/wire.ts` from the server's admin view models.
- Pages: sign-in, forgot / reset password, dashboard, notifications (`/home`), persons, shipments, lost / disposed / missing / damaged / underpaid / fees (one component), customer queries (tickets), payments, access configuration (IsAdmin), profile. What differs from Blazor: `ADMIN_QUIRKS.md`.

