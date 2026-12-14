# Bid-Bison UI / UX specification (reference for the Refunzo restyle)

This document records exactly how the Bid-Bison web app looks and behaves, so Refunzo can be built to match it. Every value was read from the Bid-Bison source. Paths are relative to `Bid-Bison/client/` unless stated otherwise; `bundle` means `public/assets/css/style.bundle.css`.

Refunzo decisions (agreed 2026-12-14): same stack and palette as Bid-Bison, Refunzo logo and name, **dark mode only**, 90% page zoom, desktop-only gate under 1024px. Section 10 maps every Refunzo page to the Bid-Bison pattern it adopts.

---

## 1. How the styling is built

Four layers, loaded in this order. Later layers win when specificity is equal.

| # | Layer | Where | What it gives |
|---|---|---|---|
| 1 | **Metronic 8** (Keenthemes, on Bootstrap 5.3.3) | `index.html:9-11` links `plugins.bundle.css`, `style.bundle.css` (1.46 MB), `style.css` (custom overrides) | Grid, utilities (`fs-*`, `fw-*`, `p-*`), `card`, `btn`, `badge`, `symbol`, `separator`, Keenicons font, `--bs-*` palette, dark palette via `<html data-bs-theme="dark">` |
| 2 | **Ant Design 5** | `src/App.tsx:25` `ConfigProvider` with `src/app/theme/antdTheme.tsx` | Tables, selects, date pickers, menus, modals, tags, tooltips, notifications |
| 3 | **styled-components global CSS** | `src/app/theme/GlobalStyle.tsx` | Remaps Metronic and antd to the design tokens through CSS variables |
| 4 | Tailwind 3 (preflight off) | `tailwind.config.js` | Barely used; ignore for layout |

Three facts that change every number:

1. **The whole page is zoomed to 90%**: `index.html:38-42` → `body { zoom: 90%; }`. A 300px sidebar shows as 270 CSS px.
2. **Root font size is 13px**: bundle `:62233-62243` → `body, html { font-size: 13px !important; font-weight: 400; font-family: Inter, Helvetica, sans-serif; }` (12px under 768px). `1rem = 13px` everywhere.
3. **Dark mode is the default** (`ThemeContext.tsx:55-58`, `localStorage.bid_bison_theme_mode`). It sets `body[data-theme]` and `html[data-bs-theme]`.

Dead code to ignore: `src/app-style.tsx` (never imported), `src/modules/pages/advertisement-report/lib/column-chart.tsx` (static demo), `src/logo.svg`.

Wrapper order (`src/App.tsx:24-34`): `ThemeProvider → ConfigProvider → AntdApp → NotificationInit → GlobalCommonContextProvider → GlobalStyle → AppRoutes`.

---

## 2. Colour palette

### 2.1 Design tokens — `src/app/theme/tokens.tsx` (source of truth)

**Brand (lines 3-11)**

| Token | Hex |
|---|---|
| primary | `#E5484D` |
| primaryHover | `#DC3E42` |
| primaryActive | `#B92B31` |
| success | `#12B76A` |
| warning | `#F79009` |
| error | `#E5484D` (same as primary) |
| info | `#2E90FA` |

**Theme (lines 13-55)** — Refunzo uses the **dark** column only.

| Token | CSS variable | Dark | Light |
|---|---|---|---|
| appBg | `--color-app-bg` | `#0E1116` | `#F7F8FA` |
| surface | `--color-surface` | `#151922` | `#FFFFFF` |
| surfaceRaised | `--color-surface-raised` | `#1B202A` | `#F2F4F7` |
| surfaceMuted | `--color-surface-muted` | `#242A35` | `#EEF2F6` |
| border | `--color-border` | `#2E3542` | `#E2E8F0` |
| borderStrong | `--color-border-strong` | `#3A4352` | `#CBD5E1` |
| textPrimary | `--color-text-primary` | `#F8FAFC` | `#18202F` |
| textSecondary | `--color-text-secondary` | `#D5DAE1` | `#475569` |
| textMuted | `--color-text-muted` | `#9AA4B2` | `#64748B` |
| textDisabled | `--color-text-disabled` | `#6F7887` | `#94A3B8` |
| primarySoft | `--color-primary-soft` | `rgba(229,72,77,0.12)` | `#FFF1F1` |
| primarySoftStrong | — | `rgba(229,72,77,0.18)` | `#FEE4E2` |
| hoverBg | `--color-hover-bg` | `rgba(255,255,255,0.06)` | `#F8FAFC` |
| sidebarBg | `--color-sidebar-bg` | `#151922` | `#FFFFFF` |
| sidebarHover | `--color-sidebar-hover` | `rgba(255,255,255,0.06)` | `#F8FAFC` |
| sidebarActive | `--color-sidebar-active` | `rgba(229,72,77,0.12)` | `#FFF1F1` |
| sidebarSubActive | `--color-sidebar-sub-active` | `rgba(229,72,77,0.08)` | `#FFF1F1` |
| sidebarActiveText | `--color-sidebar-active-text` | `#F8FAFC` | `#18202F` |
| sidebarText | `--color-sidebar-text` | `#9AA4B2` | `#64748B` |

Also `--color-primary`, `--color-primary-hover`, `--color-primary-active`. All are written onto `document.body.style` by `applyCssVars` (`ThemeContext.tsx:26-52`) in a `useLayoutEffect`.

Other token scales (lines 68-74): font sizes xs 11 / sm 12 / base 13 / md 14 / lg 16 px; radius sm 4 / md 6 / lg 8 / xl 12 px; spacing 4 / 8 / 12 / 16 / 24 px.

### 2.2 Metronic `--bs-*` palette (drives every Bootstrap class)

| Variable | Dark | Light |
|---|---|---|
| `--bs-primary` | `#e6332a` | `#e6332a` |
| `--bs-primary-active` | `#c52820` | `#c52820` |
| `--bs-success` | `#00a261` | `#17c653` |
| `--bs-info` | `#883fff` | `#7239ea` |
| `--bs-warning` | `#c59a00` | `#f6c000` |
| `--bs-danger` | `#e42855` | `#f8285a` |
| `--bs-success-light` | `#1f212a` | `#dfffea` |
| `--bs-danger-light` | `#302024` | `#ffeef3` |
| `--bs-warning-light` | `#242320` | `#fff8dd` |
| `--bs-gray-100` | `#1b1c22` | `#f9f9f9` |
| `--bs-gray-200` | `#26272f` | `#f1f1f4` |
| `--bs-gray-300` | `#363843` | `#dbdfe9` |
| `--bs-gray-500` | `#636674` | `#99a1b7` |
| `--bs-gray-700` | `#9a9cae` | `#4b5675` |
| `--bs-gray-800` | `#b5b7c8` | `#252f4a` |
| `--bs-gray-900` | `#f5f5f5` | `#071437` |
| `--bs-body-bg` | `#15171c` | `#ffffff` |
| `--bs-page-bg` | `#0f1014` | `#f9f9f9` |
| `--bs-border-color` | `#26272f` | `#f1f1f4` |
| `--bs-root-card-border-color` | `#1e2027` | `#e8e8ed` |
| `--bs-border-radius` / sm / lg | `0.65rem` / `0.3rem` / `0.85rem` | same |
| dropdown shadow | `0 0 30px rgba(0,0,0,.3)` | — |

**Two reds are on screen at once.** antd and token-driven UI use `#E5484D`; Bootstrap `.btn-primary`, `.bg-primary`, `badge-light-primary` use `#e6332a`. Likewise two greens (`#12B76A` antd, `#17c653`/`#00a261` Metronic). Copy this as is.

### 2.3 GlobalStyle remaps (GlobalStyle.tsx 380-491)

- `.page, .wrapper, .content, #kt_aside_menu, #kt_body` → app background.
- `h1-h6` → text-primary.
- `.text-gray-900 / .text-dark` → primary text; `-800 / -700` → secondary; `-600 / -500 / .text-muted` → muted; `-400 / -300` → disabled. `.fw-bolder` is coloured muted (442-443).
- `.card`, `.card-header/body/footer` → surface, border = `--color-border`.
- `.bg-white` → surface; `.bg-light / .bg-gray-100 / -200` → surfaceRaised; `.bg-body` → app background.
- `.table thead th` → surfaceRaised + muted text; `tbody td` → primary text.
- `.form-control:focus` → border primary, `box-shadow: 0 0 0 0.15rem rgba(229,72,77,0.2)`.
- `.dropdown-menu` → surfaceRaised, item hover `--color-hover-bg`.
- `.modal-content/header/footer` → surface + border. Modal backdrop `#000`, z-index 1050.
- `label` → text-secondary. `.text-primary` → `#E5484D` (678).
- Breadcrumb items muted, active primary.
- Disabled Metronic buttons (568-576): background/border `#e4e6ef`, text `#9a9fb0`, `cursor: not-allowed`.

### 2.4 Status and accent colours used in components

| Use | Colour |
|---|---|
| Notifications (filled, white text) | error `#ef4444`, success `#22c55e`, warning `#f59e0b`, info `#3b82f6` |
| BETA badge / demo banner | bg `#F5A524`, text `#3F2E00` |
| Automation note | bg `rgba(245,165,36,0.12)`, left border `3px solid #F5A524`, icon `#B07400` |
| AI dots | active `#17c653`, problem `#f6c000`, inactive `#9aa0a6`, primary dot `#1b84ff`, muted `#99a1b7` |
| Amazon buttons | `#FF9900` background, `#000` text, weight 600 |
| "Add Amazon Account" | `btn btn-warning fs-7 fw-bolder text-dark` |
| Export button | transparent, text green, `1px dashed lightgreen`; hover bg `lightgreen`, text `darkgreen` |
| Excel icon | `#4caf50` |
| Profit positive / negative | `#15803d` / `#b91c1c` |

### 2.5 Gradients

- Primary band: `linear-gradient(90deg, #E5484D 0%, #B92B31 100%)` (announcement banner); `linear-gradient(135deg, primary → primary-active)` (profile header band, pricing hero, lockout screens).
- Managed-service card: `primary-active → #1a1a2e`.
- Report tile corner: `.cornerCardReport::after` → `linear-gradient(226deg, #7a7a7a, transparent, transparent)`.

---

## 3. Typography

Font: **Inter** 300/400/500/600/700 from Google Fonts (`index.html:8`), the only web font. Root 13px; then the 90% zoom applies.

### 3.1 Metronic size classes (desktop ≥1200px; bundle `:34296+`)

| Class | rem | px |
|---|---|---|
| `fs-1` | 1.75 | 22.75 |
| `fs-2` | 1.5 | 19.5 |
| `fs-3` | 1.35 | 17.55 |
| `fs-4` | 1.25 | 16.25 |
| `fs-5` | 1.15 | 14.95 |
| `fs-6` | 1.075 | 13.98 |
| `fs-7` | 0.95 | 12.35 |
| `fs-8` | 0.85 | 11.05 |
| `fs-base` | 1 | 13 |
| `fs-2x` | 2 | 26 |
| `fs-2hx` | 2.5 | 32.5 |
| `fs-3x` | 3 | 39 |

Under 1200px, `fs-1/2/3` are fluid: `calc(1.3rem + .6vw)`, `calc(1.275rem + .3vw)`, `calc(1.26rem + .12vw)`.

Weights: `fw-semibold` 500, `fw-bold` 600, `fw-bolder` 700. Body line-height 1.5.

### 3.2 Where each size is used

| Element | Style |
|---|---|
| Page title (header) | `h1.fw-bold.fs-3.mb-0` → 17.55px / 600, `text-transform: capitalize` |
| Card title | `.card-title` 1.275rem = 16.6px / 500; `card-label fw-bolder` for chart cards |
| Dashboard section header | `fw-bold fs-2` (19.5px), text-gray-900 |
| Dashboard sub-section title | `text-primary fw-bold fs-3` |
| KPI number | `fw-bold fs-2` (19.5px); large stats `fw-bold fs-1` / `fs-2x lh-1 ls-n2` |
| KPI label | `fw-semibold fs-5 text-gray-600` |
| Table header | antd 14px / 600, colour `--bs-gray-900` (`#f5f5f5`), not uppercase |
| Table body | antd 14px, colour `--bs-gray-800` (`#b5b7c8`) |
| antd Input | 14px / 500 |
| antd Select value / placeholder | 13px / 500 |
| DatePicker input | 13px (1rem) / 600 |
| Select dropdown items | 14px, line-height 1.5714 |
| Sidebar items | 14px, sidebar text colour |
| Labels | text-secondary; helper text `text-muted fs-7` |
| Uppercase micro-labels (newer pages) | 11px / 700, uppercase, muted, `letter-spacing .5px` (profile: 11px / 600) |
| Badges | 0.85rem / 600, line-height 1 |
| BETA badge | 9px / 700, `letter-spacing .5px` |
| Banners | 13px, line-height 1.4 |

---

## 4. Spacing, radii, shadows, borders, motion

### 4.1 Radii

| Thing | Radius |
|---|---|
| antd default / LG / SM | 8 / 12 / 4 px |
| Metronic buttons, selects, pagination items | `0.65rem` (8.45px) |
| Metronic cards | `0.85rem` (11.05px) |
| Badges, btn-sm | `0.3rem` |
| Dashboard boxes | 12px; KPI tiles 8px |
| Header | `0 0 20px 20px` |
| Sidebar logo block | `0 0 30px 30px` |
| Sidebar active item | `0 6px 6px 0` |
| Auth inputs / buttons | 10px |
| Onboarding card | 16px; plan cards 16-20px; lockout card 20px |
| Notifications | 7px |

### 4.2 Shadows

- Cards: **none** (`style.css:40-42` overrides Metronic's `0 3px 4px rgba(0,0,0,.03)`).
- Dropdowns, select/date panels: `0 0 30px rgba(0,0,0,0.15)`; Metronic menus/popovers `0 0 30px rgba(0,0,0,.3)`.
- Fixed table columns: `inset ±12px 0 16px -8px rgb(0 0 0 / 20%)`.
- Sidebar logo block: `0 0 40px rgba(0,0,0,0.4)`.
- Auth card: `0 24px 50px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.05)`.
- Primary action hover: `0 8px 20px rgba(229,72,77,.34)`; profile save button `0 2px 8px rgba(229,72,77,.22)`.
- Focus rings: `0 0 0 0.15rem rgba(229,72,77,0.2)` (Bootstrap), `0 0 0 3px rgba(229,72,77,.18)` (auth, profile).

### 4.3 Borders

- Dashed is the signature: table rows `1px dashed #26272f`, card headers `1px dashed`, `separator separator-dashed`, KPI tiles and dashboard boxes `1px dashed var(--color-border)`, settings tab bar `1px dashed var(--color-border)`.
- Solid 1px `var(--color-border)` on the header, sidebar right edge, inputs and selects.

### 4.4 Scrollbar (GlobalStyle 669-675)

6px wide/high, track = app background, thumb `--color-border-strong` radius 3px, hover thumb = disabled text colour.

### 4.5 Z-index

Sticky table columns 2 · header 100 · sidebar 100 · demo banner 100 · mobile drawer overlay 1049 · drawer, modal backdrop, select dropdowns 1050 · announcement banner 1200 · lockout screens 2000 · onboarding overlay 9999.

### 4.6 Animations (GlobalStyle 19-225)

| Class | Effect |
|---|---|
| `fadeInLeftAllPage` | 0.5s, `translateX(100px)` → 0 + fade; on page roots |
| `jello-horizontal` | 0.9s, once; sidebar logo |
| `fadeInLeftInfinite` | 1s infinite `translateX(25%)`; "back" arrows |
| `tracking-in-expand-fwd` | 1s letter-spacing entrance; auth heading |
| `authFadeInBottomRuleFilter` | 1s, `translateY(-10%)` + fade |
| `slit-in-vertical` | 0.45s |
| `.shinnerLoader` | 1.5s infinite mask shimmer |
| Boot splash stroke | 2.5s infinite alternate, stroke `#E5484D`, fill `rgba(229,72,77,0)` → `#E5484D` |
| AI pill pulse | 1.6s infinite ring `rgba(23,198,83,.55)` → 0 |

### 4.7 Breakpoints

| Width | Behaviour |
|---|---|
| < 1024px | **MobileGate replaces the whole app** (except OAuth callbacks) |
| ≥ 992px | Sidebar fixed 300px; wrapper `padding-left: 300px; padding-top: 10px`; header fixed `left 320px, right 20px`, 70px; content `padding-top 85px` |
| ≥ 1200px | `fs-1/2/3` fixed sizes |
| ≤ 767.98px | root font 12px |

---

## 5. App shell

Structure (`src/modules/pages/index.tsx` ~324-397):

```
<MobileGate>
  <AnnouncementBanner/>
  div.page.d-flex.flex-row.flex-column-fluid
    <Sidebar/>                         #kt_aside
    div.wrapper.d-flex.flex-column.flex-row-fluid   #kt_wrapper
      <Header/>                        #kt_header (position: fixed)
      <DemoBanner/>
      div.content.d-flex.flex-column.flex-column-fluid   #kt_content
        <PageRouter/>  (each page: div.container-fluid#kt_content_container)
      <Footer/>
```

Content geometry: `.wrapper { padding-top: 10px; padding-left: 300px }`; `.content { padding: 85px 0 0 0 }`; `.container-fluid { padding: 0 20px !important; max-width: none }`. **No max-width** — content fills the screen.

### 5.1 Sidebar (`modules/layout/sidebar/*`)

- `#kt_aside.aside.pb-9`, fixed top/bottom/left, **width 300px**, background `var(--color-sidebar-bg)` `#151922`, `border-right: 1px solid var(--color-border)`, z-index 100, flex column. **No collapsed state** and no collapse button.
- **Logo block** `#kt_aside_logo` — classes `px-9 mb-9 py-5 mx-6 text-center d-block` (29px sides, 16px top/bottom, 29px below, 19.5px inset), `background: var(--color-surface); border-radius: 0 0 30px 30px; border: 1px solid var(--color-border); box-shadow: 0 0 40px rgba(0,0,0,0.4)`. Logo image 146px wide with `jello-horizontal`.
- **Menu area** `#kt_aside_menu.aside-menu.px-3.mb-9` — `overflow-y: auto; height: calc(100vh - 260px)`. antd `<Menu mode="inline">`, transparent, `border-inline-end: none`.
  - Item height 40px, margin 4px, padding-left 8px (level 2: 35px, level 3: 47px), icon–text gap 10px, submenu arrow `inset-inline-end: 8px`.
  - Text and icons 14px, colour `#9AA4B2`.
  - Hover: `rgba(255,255,255,.06)`.
  - **Active item**: background `rgba(229,72,77,.12)`, `border-left: 3px solid #E5484D`, `border-radius: 0 6px 6px 0`, text/icon `#F8FAFC`.
  - Parent of active page: background `rgba(229,72,77,.08)`, text active colour.
  - **No section headings**; grouping is only by collapsible submenus.
  - Icons: Keenicons `<span class="menu-icon"><i class="ki-outline ki-XXX fs-1"></i></span>` (26px icon box). Child items use a 4px round `bullet bullet-dot`.
  - "Book a Call" special item: always `#E5484D`, weight 600, `1px solid #E5484D` border, radius 6, margin-top 8.
- **Bottom user block** `#kt_aside_footer.px-4` — 50px circle avatar, name `fw-bold text-gray-800 fs-5`, email `fw-semibold text-gray-500 fs-7`, gear button `ki-outline ki-setting-2 fs-1`. Clicking opens an antd Dropdown (`w-275px`, radius 12, shadow `0 0 30px rgba(0,0,0,.3)`) with avatar/name/email, separators, **My Profile**, **Account Settings**, **Sign Out** (dark: bg surfaceMuted, border strong; hover border primary).

Bid-Bison seller menu (in order): Dashboard `ki-element-11` · B Mate `ki-message-programming` (+BETA) · Campaign Management `ki-chart-simple-2` ▸ · Automation `ki-notification-circle` ▸ · Recommendation & Alerts `ki-notification-on` · Keyword Management `ki-book` ▸ · Advertisement Report `ki-chart-pie-4` · History `ki-time` · Profit `ki-dollar` · Settings `ki-gear` · Book a Call `ki-calendar`.

### 5.2 Header (`modules/layout/header/index.tsx`)

- `#kt_header.header`, inline: `position: fixed; z-index: 100; left: 320px; right: 20px; top: var(--announcement-banner-height, 0px); border-radius: 0 0 20px 20px; background: var(--color-app-bg); border: 1px solid var(--color-border); align-items: center`. **Height 70px**, no shadow. It floats 20px off the sidebar and the right edge.
- Inner `container-fluid d-flex flex-stack flex-wrap gap-4`.
- **Left**: page title `h1.fw-bold.fs-3.mb-0.me-4` built from the first URL segment (hyphens → spaces, capitalised, with a `PAGE_TITLES` override map). **No breadcrumbs.** Then the account/marketplace `Select` (min 200px, 18×18 flag + name) when there are several profiles.
- **Right** (each item `ms-3 ms-lg-4`): AI pill (`rounded-pill px-4 py-2 fs-7 fw-semibold`, `bg-light-success`, 9px pulsing dot), **bell** (antd `Button type="text" shape="circle"` 36×36, `BellOutlined` 16px, muted colour → alerts page), **profile** (`UserOutlined` → settings), theme toggle (Refunzo: omitted). Every icon button has a `Tooltip placement="left"`. No avatar menu in the header — it lives in the sidebar.

### 5.3 Footer (`modules/layout/footer/index.tsx`)

`#kt_app_footer.app-footer.pb-3` → `container-fluid d-flex flex-column flex-md-row flex-center flex-md-stack`. Left: `text-gray-700` "Copyright ©" `fw-semibold` + **"Bid Bison"** `text-primary fw-bolder mx-1` + "{year}. All rights reserved." Right: `ul.menu.menu-gray-600.menu-hover-primary.fw-semibold` with About and Support (`menu-link px-2`).

### 5.4 Banners

- **Announcement** (trial countdown): full width, z 1200, gradient `#E5484D → #B92B31`, white 13px text, `padding 8px 40px 8px 16px`, underlined 600 link, close icon at right 10px. Writes `--announcement-banner-height`.
- **Demo**: `#F5A524` / `#3F2E00`, `padding 10px 16px`, 13px, not dismissable; button `#3F2E00` bg, white, radius 5, `5px 14px`, 700/12px.

### 5.5 Mobile gate (`modules/layout/mobile-gate/index.tsx`)

Under 1024px (`(max-width: 1023px)`, reacts to resize) the app is replaced by: centred column `min-height 100dvh; padding 40px 24px`, content `max-width 560`; 96×96 circle (primarySoft bg, 1px border) with `DesktopOutlined` 44px `#E5484D`, margin `0 auto 28px`; `h1` "Please switch to a desktop or laptop" 32px/600/1.25; paragraph 18px/1.65 text-secondary. OAuth callback paths are exempt.

### 5.6 Boot splash (`index.html:95-110`, `modules/pages/style.tsx:19-95`)

Centred SVG `viewBox 0 0 680 160`, text "Bid Bison" 96px/800, `width: min(100%, 680px)`, animated stroke (see 4.6). Error text `#9a9cae`; Reload button `8px 18px`, radius 6, `#e6332a`, white. Reused with a 14px muted caption for "Finalizing…" and OAuth-callback screens.

Lazy-route fallback inside the shell: `<div class="d-flex justify-content-center align-items-center" style="height:60vh"><div class="spinner-border text-primary"/></div>`.

---

## 6. Components

### 6.1 Tables

`component/esf-table/index.tsx` wraps antd `<Table>` in a `ConfigProvider` with `colorFillAlter: #151922`. Client sort via `localSort`, server sort via `sortOn` (`"-field"` = ascending); checkbox rows via `isCheckBoxRow`.

| Property | Value |
|---|---|
| Body cell background | `var(--color-surface)` `!important` |
| Header cell background | `var(--color-surface-raised)` `!important` |
| Header text | `#f5f5f5`, 14px / 600, not uppercase |
| Body text | `#b5b7c8`, 14px |
| Row borders | `1px dashed #26272f` (header and body) |
| Zebra / hover | none / effectively none (cells forced to surface) |
| Cell padding | antd default 16px (≈55px rows); `size="small"` in modals |
| Sticky header | `sticky={{ offsetHeader: 10 }}` |
| Scroll | `scroll={{ x: "max-content", y: "calc(100vh - 300px)" }}` (330px on campaign list, 230px on product list) |
| Fixed columns | checkbox `fixed:"left"` 80px, actions `fixed:"right"` 100px; z-index 2; edge shadow `inset ±12px 0 16px -8px rgb(0 0 0 / 20%)` |
| Totals | `<Table.Summary fixed>` row, cells `fw-bold fs-5`, first cell "Total N Campaigns" |
| Name cell | `fw-bold text-gray-800`, `cursor: pointer` |
| Row action | `btn btn-icon btn-bg-light btn-active-color-success btn-sm` + `ki-outline ki-pencil fs-2 text-success` |
| Mobile | `.ant-table-wrapper` scrolls horizontally |

**Table toolbar** (inside `card-header border-0`): search `antd Input size="large"` with `prefix={<i class="ki-outline ki-magnifier text-gray-800 fs-1"/>}`, 150–280px, searches on Enter; filter selects `size="large"` `w-150px…w-200px` that apply instantly; buttons `btn btn-light-primary btn-sm` (bulk, shows count), `btn btn-secondary btn-sm` (Column Config), `btn btn-primary btn-sm` with `ki-filter fs-2` (Filters → right Drawer `min(520px,100vw)`, footer Save + Clear All Filters); export `.export-button h-40px` with `CloudUploadOutlined`.

**Active filter chips**: `d-flex flex-wrap gap-2 px-6 pt-3` → "Showing X of Y" (`fw-semibold text-gray-700`), closable `Tag color="blue"` per filter, "Clear all" `btn-link btn-sm p-0`.

**Inline edit**: value + `ki-outline ki-pencil fs-2 text-success ms-2`; click → antd `Popover trigger="click"` titled e.g. "Update Bid" with an `Input` and `btn btn-primary btn-sm mt-4` Save. One editor open at a time. `message.loading("Loading...", 0)` while saving; row patched in place.

**Loading**: `TableSkeleton` — the real table with 10 rows, each cell `Skeleton.Input active size="small"` 16px high, radius 4, width `min(col.width - 20, 130)`. Raw tables: `getTableLoading(n)` rows of `Skeleton.Button active block`. Reloads: antd Table `loading` overlay.

**Empty**: `NoDataTable` (columns visible + antd "No data"), or `NoData type="new"`: centred `/assets/media/no-data-found.png` 350px + "No Record Found" 25px `rgb(108 111 119)`, `padding-top 23px`, `letter-spacing -0.36px`, box 400px high.

**Raw Metronic table** (manage clients): `table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4`, head `fw-bolder`, rows `bg-light`, first cell `.bdr-left-user` accent tab.

### 6.2 Pagination (`component/pagination/*`)

`d-flex flex-stack mt-5 gap-3`, two halves. Left: page-size `Select` `w-75px me-3` (opens upward) + "Showing Rows X to Y of Z" `fs-6 fw-bold text-gray-700`. Right: antd `Pagination showSizeChanger={false}`. Sizes `[10, 25, 50, 75, 100]`, default 10. Items: muted `#9AA4B2`, transparent border; hover `#E5484D` text, `rgba(229,72,77,0.08)` bg, `#E5484D` border; active `#E5484D` bg, white, weight 500, radius `0.65rem`. Size select surfaceRaised, radius `0.65rem`. Wraps and goes `size="small"` under 650px. Hidden while loading.

### 6.3 Charts

**Main chart — Highcharts** (`dashboard/lib/adv-sales-overview-chart.tsx:103-195`):

```js
Highcharts.chart("line-chart", {
  chart: { height: "480px", backgroundColor: "#151922" },
  title: "",
  xAxis: { title: { text: "Date", style: { color: "#9AA4B2" } }, categories,
           labels: { style: { color: "#9AA4B2" } }, lineColor: "#2E3542", gridLineColor: "#2E3542" },
  yAxis: [ /* 0 counts, 1 currency (opposite), 2 percent (opposite, suffix %) */
    { title: { text: "" }, labels: { formatter() { return this.value?.toLocaleString() }, style: { color: "#9AA4B2" } }, gridLineColor: "#2E3542" } ],
  legend: { itemStyle: { color: "#9AA4B2" }, itemHoverStyle: { color: "#9AA4B2" } },
  series: chartSeries.map((d, i) => ({ name: d.name, type: i == 3 ? "line" : "column",
           color: ["#8992d4", "#ca8787", "#98cabb", "#d8b349"][i] || "#A52A2A",
           data: d.data, borderColor: "#151922", borderWidth: 2, yAxis })),
  tooltip: { useHTML: true, shared: true, backgroundColor: "#1B202A", borderColor: "#2E3542",
    style: { color: "#9AA4B2", fontSize: "14px", padding: "10px" },
    pointFormatter() { return '<span style="color:'+this.color+'">●</span> <span>'+this.series.name+
      '</span>: <b>'+prefix+this.y?.toLocaleString()+suffix+'</b><br/>'; } },
});
```

Card: `card card-xxl-stretch mb-5 mb-xl-8` → `card-header border-bottom-dashed` with `card-label fw-bolder` title + optional `text-muted fw-semibold fs-7 mt-1` note; toolbar = metric multi-select (`size="large" w-200px maxTagCount="responsive"`, max 4, 5th → `message.warning("Select Only 4 Options")`) + green Excel icon; body `card-body py-2`. Loading: 480px skeleton of 20 groups × 3 `Skeleton.Node` bars (top radius `3px 3px 0 0`), a 1px baseline, label and legend placeholders. Empty: `<NoData height="225px" type="new"/>`.

**Mini bar charts — ApexCharts** (`dashboard/lib/adv-dahboard-card.tsx:222-323`): `bar`, height 200, no toolbar, `borderRadius 5`, `distributed`, `columnWidth 50%`, labels `#ffffff85`, grid `#333` dashed 4, colours `#e6332a #ff6f61 #ff9f80 #ffcccb #e68585`, legend 12px white.

**Donut — ApexCharts** (`admin/manage-user/manage-user.tsx:1438-1463`): 260×260, `donut.size 72%`, no labels/legend, stroke 2px surface, dark tooltip, 20-colour palette starting `#5b8ff9 #f7a325 #5ad8a6 #ff6b6b`; centre total 30px/700; legend list rows `8px 12px`, radius 8, surfaceRaised, 10px dots.

**Sample line — ApexCharts**: colours `#E8A020 #12B76A`, `curve: smooth`, width 3, legend top, height 260.

### 6.4 Cards and KPI tiles

- **Standard card**: `card card-xxl-stretch mb-5 mb-xl-8`. Metronic: 1px border (remapped to `--color-border`), radius `0.85rem`, no shadow. `.card-header` min-height 70px, padding `0 2.25rem`, `border-bottom: 1px dashed` (often `border-0`). `.card-body` padding `2rem 2.25rem` (usually `py-2`).
- **Dashboard filter card**: `background: var(--color-surface); border: 1px dashed var(--color-border)`; header `card-header border-0 py-5` with `d-flex flex-wrap gap-4 align-items-end`; each control has a bold label **above** it.
- **Dashboard box**: `{ borderRadius: 12px, border: 1px dashed var(--color-border), backgroundColor: var(--color-app-bg) }`, `p-5`.
- **Performance KPI tile** (`adv-detail-card.tsx:539+`): column `col-12 col-lg-6 col-xl-3`; tile `p-4 my-2`, `border: 1px dashed var(--color-border)`, `background: var(--color-surface-raised)`, `border-radius: 8px`. Row 1: label `fw-semibold fs-5 text-gray-600`, value `fw-bold fs-2`; right side 40px `symbol symbol-40px` with `symbol-label bg-light-success|danger` and an icon `fs-1`. Then `separator separator-dashed my-2`; footer: previous value `text-muted fs-6` + change badge. Loading: `Skeleton.Button active block` 100px tall.
- **Change badge**: `<span class="badge badge-light-success fs-8"><i class="ki-outline ki-arrow-up fs-5 text-success ms-n1"></i>12.5%</span>` (danger + `ki-arrow-down` for negative; zero shows as danger).
- **Simple KPI tile** (newer pages): `card p-4`, `flex 1 1 170px`; label 11px / 700 uppercase muted; value 20–22px `fw-bolder`; sub-line 12px muted.
- **Stat tile** (AI cards): `border border-gray-300 rounded px-4 py-3 bg-body`, min-width 150; 8px dot + `fs-7 text-gray-600` label; value `fs-2 fw-bold text-gray-900 lh-1`.

### 6.5 Inputs, selects, date picker

- antd `Input`: 14px/500, border `--color-border`; `size="large"` padding `7px 11px`, line-height 1.7; affix wrapper padding `0 11px`; placeholder muted.
- antd `Select`: selector surface, radius `0.65rem`, 1px border; values 13px/500; dropdown surfaceRaised, radius 8, padding 4, shadow `0 0 30px rgba(0,0,0,.15)`, z 1050; selected option weight 600 on primarySoft.
- **RangePicker** (`component/range-picker/*`): `size="large"`, width 250, `format="MMM DD, YYYY"`, `allowClear={false}`, padding `10px 10px`; input text `#ffffff94` bold 1rem; active bar `#E5484D`; presets (Yesterday, Last 7 days, This week, Last week, Last 30 days, This month, Last month, Year to date, Life Time — **no Today**) padded `15px 2px`, hover/selected `#E5484D` bg white text; today ring `1px #E5484D`; in-range `rgba(229,72,77,0.08)`; start/end `#E5484D`. Range shared across pages via `localStorage.dashboard_date_filter`.
- Segmented: antd default; `size="large"` labels 15px. Used for 7-day/14-day attribution and period pickers.
- Switch: antd default in primary; min-width 34px on lists.

### 6.6 Buttons

- Metronic `.btn`: padding `.775rem 1.5rem`, 1.1rem, weight 500, radius `.65rem`. `.btn-sm`: `.55rem 1rem`, `.95rem`, radius `.3rem`.
- Variants in use: `btn-primary` (filled `#e6332a`), `btn-light-primary`, `btn-secondary`, `btn-light`, `btn-light-danger` (modal "Close"), `btn-danger` (cancel subscription), `btn-warning` (Add Amazon Account), `btn-icon btn-bg-light` (row actions), `btn-link`.
- antd `Button type="primary"`: `#E5484D`, radius 8. Pill CTAs on lockout/pricing: radius 50 / 999.
- Busy state: `<span class="spinner-border spinner-border-sm"/>` + "Please wait...".

### 6.7 Tags and badges

- Type tags (antd preset colours, `fw-bold`): SP `gold`, SD `green`, SB `geekblue`, other `purple`.
- Status tags (`fw-bolder`, uppercase): PROPOSAL `blue`, ENABLED `green`, PAUSED `orange`, COMPLETED `purple`, other `error`.
- Missing value: `<Tag color="orange">Not set</Tag>`; muted "n/a".
- Metronic `badge`: padding `.325rem .5rem`, `.85rem`/600, radius `.3rem`; `badge-light-success|danger|primary`.
- NEW: `badge badge-light-primary fs-8 fw-bold ms-2`. BETA: section 2.4.
- Trust: `Tag color="blue"` "Read-only access", `Tag color="green"` "Revoke anytime".

### 6.8 Modals, drawers, popovers

- antd `Modal`: radius 12, surface background. Confirm-style (Undo): `centered width={440} footer={null}`, centred content, large icon, `fs-3 fw-bold` question, `text-muted fs-6` text, two `size="large"` buttons.
- react-bootstrap `Modal size="lg|md" centered backdrop="static"` for edit forms; footer `btn btn-light-danger` "Close" + `btn btn-primary`.
- Notice modals: width 560, `maskClosable={false}`, footer `btn btn-light me-2` + `btn btn-primary`.
- Deletes: antd `Popconfirm` ("Are you sure to delete this client?", Yes/No).
- Drawer: right side, surface background, `min(520px,100vw)`.
- Popover: background `--bs-gray-100` (`#1b1c22`), radius 8, shadow `0 0 30px rgba(0,0,0,.3)`, padding 12. Long text clamped (`.popoverActionIconSingleLine` / `TwoLine`) with the full value in a popover.

### 6.9 Notifications and messages

- `DisplayNotification(type, title, message, placement="topRight")`: destroys any open notification, waits 500ms, shows antd `notification` with `duration: 5`, `showProgress: true`, filled background (2.4) and white text, radius 7.
- `message.loading("Saving...", 0)` during requests, then `message.destroy()`; `message.success/warning/info` (3s) for quick feedback. Top-centre.

### 6.10 Loading, empty, error

| State | Pattern |
|---|---|
| App boot | BrandSplash |
| Lazy route | `spinner-border text-primary` centred in 60vh |
| Table first load | TableSkeleton (10 rows) |
| KPI tiles | `Skeleton.Button active block` 100px |
| Chart | shaped bar skeleton |
| Feed | `Skeleton active paragraph={{ rows: 6 }}` |
| Slow load | after 4s: `d-flex gap-3 px-4 py-3 rounded`, surface bg, `1px dashed` border, small spinner + "Loading your data (2 of 5 sections ready, 7s)…" |
| Empty | NoData image, NoDataTable, antd `Empty PRESENTED_IMAGE_SIMPLE`, or `text-center text-muted py-10 fs-6` |
| Empty data info | `Alert type="info" showIcon` |
| Route error | centred `min-height 60vh; max-width 440`, `h4.mb-2` "Something went wrong on this page", `p.text-muted.mb-4`, `btn btn-primary` "Reload page" + `btn btn-light` "Try again" |
| 404 | same block: "This page is not available" + `btn-primary` "Go to home page" |
| API error | notification with server message; newer pages `Alert type="error" showIcon` |

### 6.11 Icons and images

- **Keenicons** (Metronic font) is the main set: `ki-outline ki-<name> fs-1|fs-2|fs-3` (~416 uses). Duotone `ki-duotone` and solid also bundled.
- `@ant-design/icons` in the shell (Bell, User, Sun/Moon, Down, Close, Desktop, InfoCircle, CloudUpload, FileExcel).
- Font Awesome (~87 uses) and Bootstrap Icons (~15) appear in places.
- Images: `/assets/media/no-data-found.png`, `/assets/media/blank.png` (default avatar), `/assets/media/bg.jpg` (auth background), `/assets/media/domainImage/<marketplace_id>.png` (flags).

---

## 7. Page compositions

### 7.1 Common page skeleton

```
div.container-fluid#kt_content_container [.fadeInLeftAllPage]
  .row.gy-5.g-xl-5 > .col-xxl-12 > .card.card-xxl-stretch.mb-5.mb-xl-8
     .card-header.border-0        left: search · right: .card-toolbar (d-flex flex-wrap gap-4)
     .separator.separator-dashed.my-2
     .card-body.py-2 > .table-responsive > table
     <Pagination/>
```

The page title is **not** in the page — the header shows it. Newer pages (Profit, All Clients, History) instead use an in-page header: `d-flex flex-wrap align-items-end justify-content-between gap-3 mb-5` with `h2.mb-1` + `text-muted` period sentence on the left and controls on the right.

### 7.2 Dashboard

1. Optional report card (`card mb-6`).
2. Filter card (dashed, section 6.4): Attribution · "Current Date" RangePicker · Marketplace · Match Type · Campaign Type, labels above.
3. Info Alert when there is no data ("…Data sync can take 4–24 hours.").
4. "Daily Performance Trend" Highcharts card.
5. "Targeting" card: 2×2 grid (`col-lg-6`) of cards with `1px dashed #636363`, title + big value (`fs-1`), 65% bar chart / 35% breakdown list.
6. Dashed separator, "Campaign" card with sub-sections titled `text-primary fw-bold fs-3`: Active Campaign tiles (`col-12 col-md-6 col-lg-3`, dashboard box style), Performance KPI tiles (`col-12 col-lg-6 col-xl-3`).

Default range: last 30 days ending yesterday; comparison = previous equal period.

### 7.3 List / report pages

Card with search on the left and filters/actions in the toolbar; dashed separator; `MaxBidBar`-style notes and `Alert`s in `px-6 pt-3`; EsfTable; Pagination. Campaign list adds "folder tabs" (`btn btn-sm mx-2 px-7 fs-6`, bg `rgba(229,72,77,0.06)`, radius `20px 20px 0 0`, colour `#E5484D`, active border `rgba(229,72,77,0.76)`) over a `1px solid #E5484D` line. Drill-down detail has a back button `btn btn-icon btn-primary w-35px h-35px` with `ki-arrow-left` and antd Tabs in the card toolbar.

### 7.4 Settings

Single page with **top antd Tabs** (Profile / Amazon Account Details / Subscription Plan / Support); the tab is in the URL. Tab bar bottom border `1px dashed var(--color-border)`; tab `padding 12px 0`, 14px/500, text-secondary; active and ink bar primary.

- **Profile** (`max-width 860px; margin 0 auto`): header band gradient `135deg primary → primary-active`, radius `12px 12px 0 0`, `padding 20px 24px`, 42px translucent icon circle, title 15px/700 white, subtitle 12px 78% white. Body card surface, 1px border without top, radius `0 0 12px 12px`, `padding 24px`, `margin-bottom 16`. Form `grid 1fr 1fr; gap 16` (one column < 600px). Labels 11px/600 uppercase `letter-spacing .5px` muted. Field: height 42, radius 8, surfaceRaised, leading 13px icon; focus border primary + `0 0 0 3px` primarySoft. Save `.btn-primary-action`: radius 8, `10px 22px`, 13px/600, shadow `0 2px 8px rgba(229,72,77,.22)`, "Saving…" spinner.
- **Amazon accounts**: card header `border-bottom-dashed`, `h3` + `btn btn-warning fs-7 fw-bolder text-dark` "Add Amazon Account"; EsfTable.
- **Billing**: alerts with orange 8% tint + 3px `#f79009` left border; active plan card radius 16, padding 1.5rem, green border/halo; plan cards radius 16, padding 1.75rem, 56px primarySoft icon tile, price 2rem/800.

### 7.5 History feed

Card `card mb-5`; header `card-header border-0 pt-6` with `h2.fw-bold.text-gray-900.mb-1` + muted subtitle. Filters row: Segmented (who / when), Select, `Input.Search`. Grouped by day: heading `text-uppercase text-muted fw-bold fs-7 mb-3`; group box `border border-gray-300 rounded`; row `d-flex flex-wrap align-items-center gap-4 px-4 py-4 border-bottom` with a 45px `symbol-label bg-light-{tone} text-{tone}` icon, title `fs-6 fw-semibold`, meta `text-muted fs-7`, action button on the right. "Show more" `Button size="large"`.

### 7.6 Auth (sign in / sign up / forgot / reset)

Not split-screen: one centred glass card on a full-bleed photo (`/assets/media/bg.jpg`, cover, fixed).

- Wrapper `min-height 100vh`, inner `p-12 p-lg-40`. Decorative `.b1` / `.b2` squares 100×100 `#c0c0c0` behind opposite corners (top 92/right 91, radius on top-right 15; bottom 92/left 91, radius on bottom-left 15).
- `.auth-card rounded-4 w-md-600px p-20`: `max-width 620px; max-height calc(100vh - 48px)` scroll with hidden scrollbar; `background: rgba(11,14,20,0.78); backdrop-filter: blur(16px); border: 1px solid rgba(255,255,255,0.12)`; shadow (4.2).
- Logo centred, 120px high. Heading `.auth-heading fw-bold fs-2x tracking-in-expand-fwd` `clamp(1.5rem, 2.8vw, 2rem)`, `letter-spacing -0.02em` — "Welcome in <span class=text-primary>Bid Bison</span>"; `.auth-subheading` 0.92rem muted.
- `.auth-input` (`h-60px` sign-in, 50px elsewhere): `background rgba(24,28,38,.88); border 1px solid rgba(255,255,255,.18); radius 10px`; focus primary border + `0 0 0 3px rgba(229,72,77,.18)`.
- `.auth-submit-btn h-50px` full width: primary, radius 10, weight 700, hover `translateY(-1px)` + shadow; disabled `rgba(229,72,77,.5)`; loading "Please wait..." + `spinner-border-sm`.
- `.auth-link` primary, underline on hover. Inline validation `text-danger fs-7 mt-1`. OTP `Input.OTP variant="filled"`.

### 7.7 Onboarding wizard

Full-screen overlay (`fixed inset 0`, z 9999, app background, `padding 48px 20px 80px`). Card `max-width 920px`, surface, 1px border, radius 16, `padding 48px 52px`, shadow `0 24px 64px rgba(0,0,0,.18)`. Header: eyebrow 11px/600 `letter-spacing .08em` primary; title 26px/700; tagline 14px muted. Stepper: 36px circles, 2px border; active primary with pulsing ring; completed `#12B76A` with check; labels 10px; 2px connectors filling green over 0.5s; `margin-bottom 48`. OAuth card `max-width 560`, radius 14, `padding 28px`, 76px `#FF9900` icon tile, Amazon-orange button. Notes 12px, surfaceRaised, radius 10, `padding 14px 16px`. Footer `mt 40 pt 24` top border: "Step N of 6" 12px muted + `Button type="primary" size="large"` "Continue →". Forward-only.

### 7.8 Lockout screens

Fixed full screen, z 2000, primary gradient; white card `max-width 520`, radius 20, `padding 40px 32px`, shadow `0 25px 50px rgba(0,0,0,.28)`; 80px round icon tile; title 1.6rem bold `#1f1f1f`; text `fs-5` `#444`; pill buttons (radius 50, `px-5 py-3`).

---

## 8. UX patterns

| Pattern | Bid-Bison behaviour |
|---|---|
| Filters | Selects apply instantly; search on Enter (or 450ms debounce); advanced filters in a right Drawer or a "+ Metrics" Popover; active filters as closable blue Tags + "Clear all" |
| Persistence | Date range shared in localStorage; column choice in localStorage + server; drill-down and tabs in the URL |
| Defaults | Last 30 days ending yesterday; 10 rows per page |
| Sorting | antd column sorters; server or client |
| Inline edit | Pencil → Popover with input + Save; row patched in place |
| Bulk actions | Checkbox column + "Bulk update (n)" dropdown, disabled with tooltip when nothing is selected |
| Confirmations | Popconfirm for deletes; centred custom Modal for undo; static-backdrop Modal for edit forms |
| Feedback | antd notification top-right (5s, progress bar, solid colour); `message.loading` while saving |
| Tooltips | `InfoCircleOutlined` / `ki-information-5` next to labels with `cursor: help`; disabled buttons wrapped so the tooltip still explains why |
| Keyboard | Enter submits search and forms; Enter/Space selects cards; Esc disabled on lock modals |
| Numbers | Integers with commas; non-integers 2 decimals; money `formatMoneyCents` → always 2 decimals, sign prefix, no space (`$1,234.50`, `-$3.10`); percent `x.xx%`; **no K/M abbreviations** |
| Dates | `MMM DD, YYYY` ("Jul 29, 2026"); timestamps `MMM DD, YYYY hh:mm A`; relative `fromNow()` |
| Export | Green Excel icon (client file) or dashed green "Export" button (server CSV) |
| Motion | Page slide-in 0.5s; respects nothing special for reduced motion |

---

## 9. Files to mirror

- Theme: `src/app/theme/tokens.tsx`, `antdTheme.tsx`, `GlobalStyle.tsx`, `ThemeContext.tsx`; `public/assets/css/{plugins.bundle,style.bundle,style}.css`; Keenicons fonts.
- Shell: `src/modules/layout/{sidebar,header,footer,mobile-gate}/*`, `src/modules/pages/index.tsx`, `src/modules/pages/style.tsx` (BrandSplash), `src/router/index.tsx`.
- Components: `src/component/{esf-table,table-skeleton,no-data,no-data-table,pagination,range-picker}/*`, `src/config/index.tsx` (`DisplayNotification`, formats), `src/utils/format.ts`.
- Exemplar pages: `dashboard/*`, `campaign-management/campaign-list/campaign-list.tsx`, `targeting-report/keyword-report/index.tsx`, `history/history.tsx`, `setting/*`, `auth/lib/auth-shell.tsx`, `onboarding/*`.

---

## 10. Refunzo mapping

What each Refunzo piece becomes. Texts, API calls, validation and row-colour meaning stay as they are (Refunzo parity rules); only the look changes.

### 10.1 Shell

| Refunzo today | Becomes |
|---|---|
| `AppShell` sidebar 248/72px, collapsible, section titles | 300px fixed sidebar, no collapse, no section titles, Refunzo logo in the rounded logo block, antd Menu with Keenicons, user block + dropdown at the bottom |
| Top bar 64px with breadcrumb "Refunzo / Fee Protector" | Floating 70px header with page title only ("Fee Protector"); bell (customer) and profile icon buttons on the right |
| No footer | "Copyright © **Refunzo** {year}. All rights reserved." + About / Support |
| Mobile drawer under 992px | MobileGate under 1024px (OAuth/payment return pages exempt) |
| Nunito, Font Awesome, Bootstrap 4.6 | Inter, Keenicons (FA kept where needed), Metronic / Bootstrap 5 |
| Page max-width 1680px, 28px padding | No max-width, `container-fluid` 20px sides, 90% zoom |

Customer menu: Dashboard · Cases · All Shipments · Fee Protector · Reports · Integration · Tickets. Admin menu: Dashboard · Persons · Notifications · Customer Queries · Payments · Reconciliation ▸ (Shipments, Lost, Disposed, Missing, Damaged, Underpaid, Fees) · Access Configuration.

### 10.2 Components

| Refunzo component | Bid-Bison pattern |
|---|---|
| DataGrid | antd Table with section 6.1 styling, toolbar search with `ki-magnifier`, Filters drawer, Pagination (6.2), TableSkeleton, NoDataTable; row colours keep their `tone-*` classes, drawn as a coloured left edge and faint tint |
| StatCard | Performance KPI tile (6.4) |
| Earnings chart (chart.js) | Highcharts with section 6.3 options |
| SearchableSelect / TokenSelect | antd Select `showSearch size="large"` |
| ActionMenu (kebab) | `btn btn-icon btn-bg-light btn-sm` + antd Dropdown |
| Modal | antd Modal |
| SegmentedTabs | antd Tabs with the Settings tab style |
| Notice / ErrorBanner | antd Alert `showIcon` |
| Chip / CaseChip / TicketChip | antd Tag preset colours |
| EmptyState | NoData (image + "No Record Found" style) |
| Skeletons | antd Skeleton per 6.10 |
| BusyButton | `btn btn-primary` + `spinner-border-sm` |
| AuthCard / StatusCard | Auth glass card (7.6) / BrandSplash-style status screen |
| Native date inputs | RangePicker look (6.5) |

### 10.3 Pages

| Refunzo page | Bid-Bison pattern |
|---|---|
| Dashboard (customer + admin) | Dashboard (7.2): dashed filter card → 4 KPI tiles → Earnings chart card |
| Cases, Reports, Notifications, Payments, admin Notifications | Report table page (7.3) |
| Shipments, Fee Protector, 7 reconciliation pages | Campaign-list pattern: toolbar, Filters drawer, fixed columns, summary as KPI tiles |
| Tickets (customer + admin) | Tabs + report tables |
| Edit ticket | Card with feed-style message rows (7.5) |
| Integration (Settings) | Settings tabs (7.4) |
| Profile / Password (customer + admin) | Settings Profile tab (7.4) |
| Persons, Access Configuration | Manage-users table pattern |
| Help | NoData in a card |
| Sign in / sign up / forgot / reset (customer + admin) | Auth glass card (7.6); sign-up steps use the onboarding stepper look |
| Home (connect Amazon) | Onboarding OAuth card (7.7) |
| Redirect, Results, Confirmation, Payment confirm, Log out | Splash / status screen |
| 404 | Route error block (6.10) |

---

## 11. Implementation status in Refunzo (2026-12-14)

| Area | Status |
|---|---|
| Stack (Metronic 8 / BS5, antd 5, GlobalStyle, Keenicons, Inter, 90% zoom, dark only) | Done (`index.html`, `src/app/theme/*`) |
| Shell: sidebar, header title, footer, MobileGate, BrandSplash, route spinner | Done (`src/ui/AppShell.tsx`, `src/ui/shell/*`) |
| Tables | antd Table (`components/DataGrid.tsx`): dashed rows, raised header, pinned columns via CSS sticky, skeleton rows, NoData, Filters in a right Drawer (520px), Bid-Bison footer "Showing Rows X to Y of Z". antd's `scroll`/`sticky` header is not used (it splits the table in two) |
| Charts | Highcharts with the 6.3 settings (`lib/chartTheme.ts`) |
| KPI tiles, filter card, tabs, chips, alerts, buttons | Restyled (`src/app/theme/refunzo.css`) |
| Date range | antd RangePicker with Bid-Bison presets (`ui/DateRangeField.tsx`) |
| Dialogs | antd Modal (`components/Modal.tsx`) |
| Dropdowns | Refunzo's SearchableSelect, styled like antd Select (kept: page tests and helpers rely on its `data-value` combobox/options) |
| Page title | top header only; `PageHeader`'s heading and description are visually hidden (Bid-Bison shows no text above the first card) |
| List page layout (7.1 / 7.3) | One card per page: the page filters (seller account, client, merchant) go in the table card's top row through DataGrid's `toolbar` prop, with a small inline label; 70px top row, full-width dashed line, table and pagination inset 2.25rem. Only the dashboards and Access Configuration keep a separate filter card (Bid-Bison's dashboard does the same; Access Configuration's picker decides whether a table shows at all) |
| Panel cards (6.4) | a `.ui-card-title` that opens a `.ui-card-pad` card is its 70px header row with a dashed line under it |
| Loading bar | takes no room; floats in the gap above the next block |
| Profile pages | gradient-band sections (`ui/ProfileSection.tsx`) |
| Ticket thread | history-feed rows |
| Sign-up steps, connect Amazon, 404 | onboarding stepper look, OAuth card (Amazon orange), NotFound block |
