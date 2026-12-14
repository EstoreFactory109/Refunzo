import { createGlobalStyle } from 'styled-components';

// Ported from Bid-Bison client/src/app/theme/GlobalStyle.tsx (dark only; light-mode and Bid-Bison-only selectors removed).
// Every colour comes from the CSS variables applyTheme() writes on <body>. See docs/BIDBISON_UI_SPEC.md.
export const GlobalStyle = createGlobalStyle`
  body {
    background: var(--color-app-bg);
    color: var(--color-text-primary);
  }

  .shinnerLoader {
    -webkit-mask: linear-gradient(-60deg, rgb(0, 0, 0) 30%, rgba(0, 0, 0, 0.11), rgb(0, 0, 0) 70%) right center / 300% 100%;
    background-repeat: no-repeat;
    animation: 1.5s ease 0s infinite normal none running shinnerLoader;
  }
  @keyframes shinnerLoader {
    100% { -webkit-mask-position: left center; }
  }

  .fadeInLeftInfinite {
    animation-duration: 1s;
    animation-fill-mode: both;
    animation-iteration-count: infinite;
    animation-name: fadeInLeftInfinite;
    animation-timing-function: alternate;
    z-index: 99;
  }
  @keyframes fadeInLeftInfinite {
    from { opacity: 1; transform: translateX(25%); }
    to { opacity: 1; }
  }

  .fadeInLeftAllPage {
    animation-duration: 0.5s;
    animation-fill-mode: both;
    animation-name: fadeInLeftAllPage;
  }
  @keyframes fadeInLeftAllPage {
    0% { opacity: 0; transform: translateX(100px); }
    100% { transform: translateX(0px); opacity: 1; }
  }

  .authFadeInBottomRuleFilter {
    animation-duration: 1s;
    animation-fill-mode: both;
    animation-name: authFadeInBottomRuleFilter;
    z-index: 99;
  }
  @keyframes authFadeInBottomRuleFilter {
    from { opacity: 0; transform: translateY(-10%); }
    to { opacity: 1; }
  }

  .apexcharts-xaxistooltip.apexcharts-theme-light {
    background: #fff !important;
  }

  .modal-backdrop {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 1050;
    width: 100% !important;
    height: 100% !important;
    background-color: #000;
  }

  .popoverActionIconSingleLine {
    display: -webkit-box;
    -webkit-line-clamp: 1;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-all;
    svg {
      font-size: 24px;
      color: var(--color-primary);
      opacity: 0.72;
      cursor: pointer;
      transition: opacity 0.15s, color 0.15s;
      &:hover { color: var(--color-primary-hover); opacity: 1; }
    }
  }

  .popoverActionIconTwoLine {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-all;
    svg {
      font-size: 24px;
      color: var(--color-primary);
      opacity: 0.72;
      cursor: pointer;
      transition: opacity 0.15s, color 0.15s;
      &:hover { color: var(--color-primary-hover); opacity: 1; }
    }
  }

  .ant-input {
    font-size: 14px !important;
    font-weight: 500 !important;
    border-color: var(--color-border);
  }
  .ant-input-sm { padding: 0px 7px; }
  .ant-input-lg {
    padding: 7px 11px !important;
    line-height: 1.7 !important;
  }
  .ant-input::placeholder { color: var(--color-text-muted) !important; }
  .ant-input-affix-wrapper { padding: 0px 11px !important; }

  .ant-select-selection-placeholder {
    font-size: 13px !important;
    font-weight: 500 !important;
    color: var(--color-text-muted) !important;
  }
  .ant-select-selection-item {
    font-size: 13px !important;
    font-weight: 500 !important;
  }


  .tracking-in-expand-fwd {
    animation: tracking-in-expand-fwd 1s cubic-bezier(0.215, 0.610, 0.355, 1.000) both;
  }
  @keyframes tracking-in-expand-fwd {
    0% { letter-spacing: -0.5em; transform: translateZ(-700px); opacity: 0; }
    40% { opacity: 0.6; }
    100% { transform: translateZ(0); opacity: 1; }
  }

  .slit-in-vertical {
    animation: slit-in-vertical 0.45s ease-out both;
  }
  @keyframes slit-in-vertical {
    0% { transform: translateZ(-800px) rotateY(90deg); opacity: 0; }
    54% { transform: translateZ(-160px) rotateY(87deg); opacity: 1; }
    100% { transform: translateZ(0) rotateY(0); }
  }

  .cornerCardReport::before {
    content: '';
    width: 0px;
    height: 0px;
    border-style: solid;
    border-width: 0 25px 25px 0;
    border-color: transparent var(--color-surface) transparent transparent;
    position: absolute;
    top: 0;
    right: 9px;
    border-radius: 0px 6px 0px 0px;
  }
  .cornerCardReport::after {
    content: '';
    width: 25px;
    height: 25px;
    background-image: linear-gradient(226deg, #7a7a7a, transparent, transparent);
    position: absolute;
    top: 0;
    right: 9px;
    border-radius: 0px 6px 0px 0px;
    animation: flip-diagonal-1-bl 0.7s cubic-bezier(0.455, 0.030, 0.515, 0.955) both;
  }

  .flip-diagonal-1-bl {
    animation: flip-diagonal-1-bl 1.5s cubic-bezier(0.455, 0.030, 0.515, 0.955) both;
  }
  @keyframes flip-diagonal-1-bl {
    0% { transform: rotate3d(1, 1, 0, 0deg); }
    100% { transform: rotate3d(1, 1, 0, -180deg); }
  }

  .flip-scale-down-diag-1 {
    animation: flip-scale-down-diag-1 0.5s linear both;
  }
  @keyframes flip-scale-down-diag-1 {
    0% { transform: scale(1) rotate3d(1, 1, 0, 0deg); }
    50% { transform: scale(0.4) rotate3d(1, 1, 0, -90deg); }
    100% { transform: scale(1) rotate3d(1, 1, 0, -180deg); }
  }

  .swing-top-left-fwd {
    animation: swing-top-left-fwd 0.4s cubic-bezier(0.250, 0.460, 0.450, 0.940) both;
  }
  @keyframes swing-top-left-fwd {
    0% { transform: rotate3d(-1, 1, 0, 0deg); transform-origin: 0% 0%; }
    100% { transform: rotate3d(-1, 1, 0, -180deg); transform-origin: 0% 0%; }
  }

  .jello-horizontal {
    animation: jello-horizontal 0.9s both;
  }
  @keyframes jello-horizontal {
    0%   { transform: scale3d(1, 1, 1); }
    30%  { transform: scale3d(1.25, 0.75, 1); }
    40%  { transform: scale3d(0.75, 1.25, 1); }
    50%  { transform: scale3d(1.15, 0.85, 1); }
    65%  { transform: scale3d(0.95, 1.05, 1); }
    75%  { transform: scale3d(1.05, 0.95, 1); }
    100% { transform: scale3d(1, 1, 1); }
  }


  .ant-input-number-outlined.ant-input-number-disabled {
    color: var(--color-text-disabled) !important;
  }

  .export-button {
    background: transparent !important;
    padding: 0 calc(1.5rem + 1px) !important;
    color: green !important;
    transition: 0.4s;
    height: 40px;
    padding-bottom: 2px !important;
    border: 1px dashed lightgreen !important;
    &:hover {
      color: darkgreen !important;
      background-color: lightgreen !important;
    }
    .anticon-cloud-upload {
      font-size: 20px;
      margin-right: 7px;
      position: relative;
      top: 4px;
    }
  }

  .ant-select-selection-item-content div div { display: none !important; }

  .ant-select .ant-select-selector {
    background: var(--color-surface);
    border-radius: 0.65rem;
    border: 1px solid var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }

  .ant-select-filled:not(.ant-select-disabled):not(.ant-select-customize-input):not(.ant-pagination-size-changer) .ant-select-selector {
    background: var(--color-surface) !important;
    border-color: var(--color-primary);
    outline: 0;
  }

  .ant-select-single.ant-select-lg.ant-select-open .ant-select-selection-item,
  .ant-select-single.ant-select-open .ant-select-selection-item {
    color: var(--color-text-primary);
  }

  .ant-pagination-item-link span { top: 0px !important; }
  .ant-select .ant-select-arrow { color: var(--color-text-muted) !important; }

  .ant-select-dropdown {
    box-sizing: border-box;
    margin: 0;
    padding: 4px;
    color: var(--color-text-primary);
    font-size: 14px;
    line-height: 1.5714285714285714;
    list-style: none;
    position: absolute;
    top: -9999px;
    z-index: 1050;
    overflow: hidden;
    font-variant: initial;
    background-color: var(--color-surface-raised);
    border-radius: 8px;
    outline: none;
    box-shadow: 0px 0px 30px rgba(0, 0, 0, 0.15);
  }
  .ant-select-dropdown .ant-select-item-option-selected:not(.ant-select-item-option-disabled) {
    color: var(--color-text-primary);
    font-weight: 600;
    background-color: var(--color-primary-soft);
  }
  .ant-select-dropdown .ant-select-item { color: var(--color-text-primary); }

  .ant-empty-normal .ant-empty-description { color: var(--color-text-muted); }
  .ant-picker .ant-picker-suffix { color: var(--color-text-muted); }
  .ant-picker-input input {
    color: var(--color-text-secondary) !important;
    font-weight: 600;
    font-size: 1rem !important;
  }
  .ant-picker .ant-picker-separator { color: var(--color-text-disabled); }
  .ant-picker-filled:focus, .ant-picker-filled:focus-within {
    outline: 0;
    border-color: var(--color-border-strong);
    background-color: var(--color-surface-raised);
  }
  .ant-picker-dropdown .ant-picker-panel-container {
    background-color: var(--color-surface-raised);
    box-shadow: 0px 0px 30px rgba(0, 0, 0, 0.15);
  }
  .ant-picker-dropdown .ant-picker-range-arrow::before { background: var(--color-surface-raised); }
  .ant-picker-dropdown .ant-picker-cell-in-view { color: var(--color-text-muted); }
  .ant-picker-dropdown { color: var(--color-text-primary); }
  .ant-picker-cell-in-range::before { background: var(--color-primary-soft) !important; }
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-selected .ant-picker-cell-inner,
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-range-start .ant-picker-cell-inner,
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-range-end .ant-picker-cell-inner {
    color: #fff !important;
    background: var(--color-primary) !important;
  }
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-in-range:not(.ant-picker-cell-disabled):before,
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-range-start:not(.ant-picker-cell-disabled):before,
  .ant-picker-dropdown .ant-picker-cell-in-view.ant-picker-cell-range-end:not(.ant-picker-cell-disabled):before {
    background: var(--color-primary-soft);
  }
  .ant-picker-dropdown .ant-picker-header-view > button {
    color: var(--color-text-primary);
    font-weight: inherit;
  }
  .ant-picker-dropdown .ant-picker-content th {
    height: 36px;
    color: var(--color-text-primary);
    vertical-align: middle;
  }

  .ant-table-wrapper .ant-table-cell-fix-left,
  .ant-table-wrapper .ant-table-cell-fix-right {
    position: sticky !important;
    z-index: 2;
    background: var(--color-surface) !important;
  }
  .ant-table-cell { background: var(--color-surface) !important; }
  .ant-table-wrapper .ant-table-thead > tr > th,
  .ant-table-wrapper .ant-table-thead > tr > td {
    background: var(--color-surface-raised) !important;
  }
  .ant-table-wrapper .ant-table-ping-right .ant-table-cell-fix-right-first::after,
  .ant-table-wrapper .ant-table-ping-right .ant-table-cell-fix-right-last::after {
    box-shadow: inset -12px 0 16px -8px rgb(0 0 0 / 20%);
  }
  .ant-table-wrapper .ant-table-ping-left .ant-table-cell-fix-left-first::after,
  .ant-table-wrapper .ant-table-ping-left .ant-table-cell-fix-left-last::after {
    box-shadow: inset 12px 0 16px -8px rgb(0 0 0 / 20%);
  }

  .ant-drawer .ant-drawer-content { background: var(--color-surface); }

  .ant-segmented.ant-segmented-lg .ant-segmented-item-label { font-size: 15px; }

  .ant-select-outlined:not(.ant-select-customize-input) .ant-select-selector {
    background: var(--color-surface);
  }

  /* ── Layout wrappers (Metronic) ───────────────────────────────────────── */
  .page, .d-flex.flex-column-fluid,
  #kt_wrapper, .wrapper,
  #kt_content, .content,
  #kt_aside_menu, .aside-menu,
  #kt_body {
    background: var(--color-app-bg) !important;
  }

  /* ── Headings & generic text ──────────────────────────────────────────── */
  h1, h2, h3, h4, h5, h6 {
    color: var(--color-text-primary);
  }

  /* Bootstrap text-gray-* utilities */
  .text-gray-900, .text-dark { color: var(--color-text-primary) !important; }
  .text-gray-800, .text-gray-700 { color: var(--color-text-secondary) !important; }
  .text-gray-600, .text-gray-500 { color: var(--color-text-muted) !important; }
  .text-gray-400, .text-gray-300 { color: var(--color-text-disabled) !important; }
  .text-muted { color: var(--color-text-muted) !important; }

  /* ── Cards ────────────────────────────────────────────────────────────── */
  .card {
    background: var(--color-surface) !important;
    border-color: var(--color-border) !important;
  }
  .card-body, .card-header, .card-footer {
    background: var(--color-surface) !important;
    border-color: var(--color-border) !important;
    color: var(--color-text-primary);
  }

  /* ── Bootstrap background utilities ──────────────────────────────────── */
  .bg-white { background: var(--color-surface) !important; }
  .bg-light, .bg-gray-100, .bg-gray-200 {
    background: var(--color-surface-raised) !important;
  }
  .bg-body { background: var(--color-app-bg) !important; }

  /* ── Bootstrap border utilities ──────────────────────────────────────── */
  .border, .border-top, .border-bottom, .border-start, .border-end {
    border-color: var(--color-border) !important;
  }
  .border-gray-300, .border-gray-200 { border-color: var(--color-border) !important; }

  /* ── Bootstrap table ──────────────────────────────────────────────────── */
  .table {
    color: var(--color-text-primary) !important;
    border-color: var(--color-border) !important;
  }
  .table thead tr th, .table thead tr td {
    background: var(--color-surface-raised) !important;
    color: var(--color-text-muted) !important;
    border-color: var(--color-border) !important;
  }
  .table tbody tr td {
    color: var(--color-text-primary) !important;
    border-color: var(--color-border) !important;
  }
  .table-row-dashed tbody tr {
    border-bottom-color: var(--color-border) !important;
  }
  .fw-bolder { color: var(--color-text-muted) !important; }

  /* ── Bootstrap form controls ─────────────────────────────────────────── */
  .form-control, .form-select {
    background: var(--color-surface) !important;
    border-color: var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }
  .form-control::placeholder, .form-select::placeholder {
    color: var(--color-text-muted) !important;
  }
  .form-control:focus, .form-select:focus {
    background: var(--color-surface) !important;
    border-color: var(--color-primary) !important;
    color: var(--color-text-primary) !important;
    box-shadow: 0 0 0 0.15rem rgba(229, 72, 77, 0.2) !important;
  }
  .input-group-text {
    background: var(--color-surface-raised) !important;
    border-color: var(--color-border) !important;
    color: var(--color-text-muted) !important;
  }
  label { color: var(--color-text-secondary); }

  /* ── Bootstrap dropdown ──────────────────────────────────────────────── */
  .dropdown-menu {
    background: var(--color-surface-raised) !important;
    border-color: var(--color-border) !important;
  }
  .dropdown-item {
    color: var(--color-text-primary) !important;
  }
  .dropdown-item:hover, .dropdown-item:focus {
    background: var(--color-hover-bg) !important;
    color: var(--color-text-primary) !important;
  }
  .dropdown-divider { border-color: var(--color-border) !important; }

  /* ── Bootstrap modal ─────────────────────────────────────────────────── */
  .modal-content {
    background: var(--color-surface) !important;
    border-color: var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }
  .modal-header, .modal-footer {
    background: var(--color-surface) !important;
    border-color: var(--color-border) !important;
  }
  .modal-title { color: var(--color-text-primary) !important; }
  .btn-close { filter: var(--bs-btn-close-filter); }

  /* ── Auth pages: modern red-black styling ───────────────────────────── */
  .auth-shell {
    min-height: 100vh !important;
    overflow-y: hidden !important;
    overflow-x: hidden !important;
    background-size: cover !important;
    background-position: center !important;
  }

  .auth-card {
    width: 100%;
    max-width: 620px;
    max-height: calc(100vh - 48px);
    overflow: auto;
    scrollbar-width: none;
    background: rgba(11, 14, 20, 0.78) !important;
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.12) !important;
    box-shadow: 0 24px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  .auth-card::-webkit-scrollbar { display: none; }

  .auth-heading-wrap {
    margin-bottom: 1.25rem !important;
  }
  .auth-heading {
    color: var(--color-text-primary) !important;
    font-size: clamp(1.5rem, 2.8vw, 2rem) !important;
    line-height: 1.2 !important;
    letter-spacing: -0.02em;
  }
  .auth-subheading {
    color: var(--color-text-muted) !important;
    font-size: 0.92rem !important;
  }

  .auth-input {
    background: rgba(24, 28, 38, 0.88) !important;
    border: 1px solid rgba(255, 255, 255, 0.18) !important;
    color: var(--color-text-primary) !important;
    border-radius: 10px !important;
    transition: border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease;
  }
  .auth-input::placeholder {
    color: var(--color-text-muted) !important;
  }
  .auth-input:focus,
  .auth-input.ant-input-affix-wrapper-focused,
  .auth-input.ant-input-outlined:focus {
    border-color: var(--color-primary) !important;
    background: rgba(24, 28, 38, 0.98) !important;
    box-shadow: 0 0 0 3px rgba(229, 72, 77, 0.18) !important;
  }

  .auth-submit-btn {
    background: var(--color-primary) !important;
    color: #fff !important;
    border: 1px solid transparent !important;
    border-radius: 10px !important;
    font-weight: 700 !important;
    transition: all 0.2s ease;
  }
  .auth-submit-btn:hover:not(:disabled) {
    background: var(--color-primary-hover) !important;
    transform: translateY(-1px);
    box-shadow: 0 8px 20px rgba(229, 72, 77, 0.34) !important;
  }
  .auth-submit-btn:active:not(:disabled) {
    background: var(--color-primary-active) !important;
    transform: translateY(0);
    box-shadow: none !important;
  }
  /* A disabled button must look disabled. Metronic's .btn.btn-success (and -primary, -danger...)
     paints the colour after .btn:disabled, so a disabled Harvest button stayed bright green. */
  button.btn:disabled,
  a.btn.disabled,
  .btn.disabled {
    background-color: #e4e6ef !important;
    border-color: #e4e6ef !important;
    color: #9a9fb0 !important;
    opacity: 1 !important;
    cursor: not-allowed;
  }
  .auth-submit-btn:disabled {
    opacity: 0.55 !important;
    cursor: not-allowed !important;
    background: rgba(229, 72, 77, 0.5) !important;
    color: rgba(255, 255, 255, 0.9) !important;
  }

  .auth-link,
  .auth-footer-text .text-primary {
    color: var(--color-primary) !important;
    transition: opacity 0.18s ease, text-decoration-color 0.18s ease;
    text-decoration: underline;
    text-decoration-color: transparent;
  }
  .auth-link:hover,
  .auth-footer-text .text-primary:hover {
    opacity: 0.88;
    text-decoration-color: currentColor;
  }

  .auth-footer-text {
    color: var(--color-text-secondary) !important;
    margin-top: 0.25rem;
  }


  @media (max-width: 992px) {
    .auth-card {
      max-height: calc(100vh - 24px);
      padding: 1.5rem !important;
    }
  }


  /* ── Breadcrumb ──────────────────────────────────────────────────────── */
  .breadcrumb-item, .breadcrumb-item a {
    color: var(--color-text-muted) !important;
  }
  .breadcrumb-item.active { color: var(--color-text-primary) !important; }
  .breadcrumb-item + .breadcrumb-item::before {
    color: var(--color-text-disabled) !important;
  }

  /* ── Bootstrap badge / pill ──────────────────────────────────────────── */
  .badge.bg-secondary { background: var(--color-surface-muted) !important; }

  /* ── Scrollbar (dark enough in both modes) ───────────────────────────── */
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: var(--color-app-bg); }
  ::-webkit-scrollbar-thumb {
    background: var(--color-border-strong);
    border-radius: 3px;
  }
  ::-webkit-scrollbar-thumb:hover { background: var(--color-text-disabled); }

  /* ── Bootstrap text-primary → brand primary (prevents Bootstrap blue) ── */
  .text-primary { color: var(--color-primary) !important; }

  /* ── Metronic separator: theme-aware dashed line ────────────────────── */
  .separator {
    height: 0;
    border: none;
    border-top: 1px solid var(--color-border);
    background: transparent;
    opacity: 1;
  }
  .separator-dashed {
    border-top-style: dashed !important;
  }


  /* ── Responsive: Tablet & Mobile (≤ 991px) ──────────────────────────── */
  @media (max-width: 991.98px) {

    /* Sidebar: show as off-canvas when .sm-new-drawer is active */
    #kt_aside.sm-new-drawer {
      display: flex !important;
      position: fixed !important;
      top: var(--announcement-banner-height, 0px) !important;
      left: 0 !important;
      height: calc(100vh - var(--announcement-banner-height, 0px)) !important;
      width: 280px !important;
      z-index: 1050 !important;
      overflow-y: auto !important;
      box-shadow: 6px 0 32px rgba(0, 0, 0, 0.42) !important;
    }

    /* Header: full width — overrides inline left:320px set at mount */
    #kt_header {
      left: 0 !important;
      right: 0 !important;
      border-radius: 0 !important;
    }

    /* Tables: horizontal scroll with touch momentum */
    .ant-table-wrapper {
      overflow-x: auto !important;
      -webkit-overflow-scrolling: touch;
    }

    /* Modals: fit within mobile viewport */
    .ant-modal {
      max-width: calc(100vw - 16px) !important;
      margin: 8px auto !important;
    }
    .ant-modal-content {
      padding: 16px !important;
    }

    /* Cards: tighter padding on mobile */
    .card-body {
      padding: 1rem !important;
    }

    /* Auth: allow vertical scroll, remove max-height clamp */
    .auth-shell {
      overflow-y: auto !important;
      align-items: flex-start !important;
      min-height: 100vh !important;
    }
    .auth-card {
      max-height: none !important;
      margin: 12px auto !important;
      width: calc(100% - 24px) !important;
      max-width: 100% !important;
    }

    /* Form rows in auth: reduce gutter */
    .auth-card .row.g-5 {
      --bs-gutter-y: 0.75rem;
    }

    /* Footer: tighter spacing */
    .footer {
      padding: 10px 16px !important;
      text-align: center;
    }
  }

  /* Tablet: sidebar slightly wider */
  @media (min-width: 576px) and (max-width: 991.98px) {
    #kt_aside.sm-new-drawer {
      width: 300px !important;
    }
  }
`;

