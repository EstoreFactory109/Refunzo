# Blazor -> React conversion rules

> 2026-12-14: both apps now use Bid-Bison's UI (Metronic 8 / Bootstrap 5 + antd 5 + Highcharts, dark only, 90% zoom, <1024px desktop gate). The spec and the Refunzo mapping are in `docs/BIDBISON_UI_SPEC.md`; Refunzo's component styles are `src/app/theme/refunzo.css`. `src/styles/*` (ui.css, Bootstrap 4, Blazorise) and Chart.js are gone. Behaviour, texts and API calls are unchanged.

> 2026-11-19: the back office (`src/admin`) was redesigned on top of this conversion (new look, same behaviour): see `ADMIN_QUIRKS.md`, section "UI redesign". The customer app (`src/pages`) got the same redesign the same day (see `QUIRKS.md`). The rules below still describe how behaviour is ported; where they mention the original CSS, it now applies to the back office only (`admin-original.css`): the customer side loads Bootstrap + `src/styles/ui.css`.

Source: `../eStore.Refunds/eStore.Refunds/Client` (Pages/*.razor, Shared/*.razor). Target: `src/pages/<Name>.tsx` (default export, one per razor page).
The server (the API contract) is in `../server/src/controllers`; the JSON shapes are `src/types/wire.ts`.

## Principle
Identical behaviour, not "better" behaviour: same API calls (exact paths and verbs), same validation rules and messages, same texts, same session gating, same formatting,
same quirks. Anything odd you keep gets a `// PARITY-QUIRK:` comment and one line in `QUIRKS.md` of this folder (create/append, keep the format `- <page>: <what>`).

## What already exists (do NOT edit these; if you need a change, say so in your final report)
- `src/api/client.ts`: `api.get<T>(path)` = `GetFromJsonAsync` (throws `ApiError` on non-2xx, `null` on empty/204); `api.send('GET'|'POST', path, body?)` = `GetAsync`/`PostAsJsonAsync`
  (never throws on a status, gives `{ ok, status, text, json<T>() }`); `api.post<T>(path, body)`; `api.url(path)` for download links (`<a href>` / `window.location`).
  Paths are written like the Blazor code did, WITHOUT a leading slash: `api.get('api/Authentication/person/tokens')` is wrong, use `api.get('Authentication/person/tokens')`
  (the `/app/api` base is added for you).
- `src/state/session.tsx`: `useSession()` = ISessionStorage (`isUserLoggedIn`, `isUserAmazonConnected`, `userName`, `userId`, `set(patch)`, `reset()`). In-memory, lost on refresh, as in Blazor.
- `src/components/LogOff.tsx`: `<LogOff />` (what `<LogOff></LogOff>` did).  `Spinner` (SpinKit Wave: `color`, `size`, `centered`), `Modal` (`open,title,onClose,footer,size`),
  `DataGrid` (Blazorise DataGrid stand-in: per-column contains-filters, single sort, pager with page sizes 5/10/25/100/500; columns via `Column<T>`),
  `useActiveNav('cases')` (= `Layout.CasesActive = "active"`; call it in pages that set an active item).
- `src/lib/format.ts`: `formatDate(iso, 'dd-MMM-yyyy' | 'dd-MMM-yyyy HH:mm' | 'dd-MMM-yyyy hh:mm tt' | 'MMM, yyyy')`, `formatN2`, `formatN0`, `str`, `containsCI`.
- Layout: pages that had `@layout AuthLayout` are rendered inside `AuthShell` by `src/App.tsx` (do not render the layout yourself). Pages without a layout render bare.
- Routing: `react-router-dom` v6, `basename="/app"`. `Navigation.NavigateTo("x")` -> `useNavigate()('/x')`; `NavigateTo(url, forceLoad: true)` -> `window.location.assign`.
  Original link hrefs like `href="dashboard"` are relative to `/app/`.
- Styling: the original CSS is loaded as is (Bootstrap 4.6.1, SB Admin 2, Font Awesome). Keep the original class names and inline styles; Blazorise components render Bootstrap 4 markup
  (`Select` -> `<select class="custom-select">`, `TextEdit` -> `<input class="form-control">`, `Button` -> `<button class="btn btn-...">`, `Validation` -> `is-invalid` + `.invalid-feedback`).
- JS interop: `JS.InvokeVoidAsync("closeSpinHome")` hid a start-up spinner div in the host page; in React that div does not exist, so just omit it.

## Rules for each page
1. Read the whole `.razor` file, including the `@code` block, before writing. Port every method, field and branch. Blazor `StateHasChanged` + `Task.Delay(5)` pauses are rendering hacks: drop them.
2. Blazorise `Validations` / `Validation` / `ValidationError`: port the exact validation rules and messages, shown when the original showed them (on submit vs on change).
3. Server data comes as the wire types (`src/types/wire.ts`); dates are naive ISO strings. Guid values are strings; `Guid.Empty` = `'00000000-0000-0000-0000-000000000000'`.
4. Tests: one `src/pages/<Name>.test.tsx` per page with Vitest + Testing Library. Mock `fetch` (`vi.stubGlobal('fetch', ...)`) and assert the calls (URL, method, JSON body) and the visible result
   for the main flows and every gate/branch that is easy to reach (not logged in -> redirected to `/`, validation errors, error answers). Wrap in `MemoryRouter` + `SessionProvider initial={{...}}`.
   Run with `npx vitest run src/pages/<Name>.test.tsx`, and `npx tsc --noEmit` for the whole project.
5. Only touch the files of your pages (plus new page-private components next to them, e.g. `src/pages/shipments/...`, or new files in `src/components` with names nobody else would pick). Never edit
   shared files listed above or another group's pages; other agents work in parallel.
6. Final report: what you ported, what differs on purpose (and why), anything that could not be converted exactly (e.g. Blazorise features), shared-file changes you need, test results.
