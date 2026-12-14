import styled from 'styled-components';

/**
 * Bid-Bison's sidebar menu styling (modules/layout/sidebar/style.tsx), dark only, plus the user menu that opens from the sidebar footer.
 * Sizes: 300px sidebar (Metronic .aside), 40px menu items, 14px text, active item = soft red background + 3px red left bar.
 */
export const SidebarWrapper = styled.div`
  .ant-menu-root.ant-menu-inline { border-inline-end: none !important; }
  .ant-menu-light { background: transparent !important; border-inline-end: none !important; }

  .ant-menu-root > .ant-menu-submenu > .ant-menu-submenu-title { padding-left: 8px !important; }
  .ant-menu-root > .ant-menu-item { padding-left: 8px !important; }
  .ant-menu-root > .ant-menu-submenu > .ant-menu-sub > .ant-menu-item { padding-left: 35px !important; }
  .ant-menu .ant-menu-submenu-title .ant-menu-item-icon + span { margin-inline-start: 10px !important; }
  .ant-menu-inline .ant-menu-submenu-title { padding-inline-end: 30px !important; }
  .ant-menu .ant-menu-submenu-arrow { inset-inline-end: 8px !important; }

  .ant-menu-light {
    .ant-menu-submenu-title .ant-menu-title-content,
    .ant-menu-item .ant-menu-item-icon,
    .ant-menu-item .ant-menu-title-content > a,
    .ant-menu-item .ant-menu-title-content {
      font-size: 14px;
      color: var(--color-sidebar-text) !important;
    }
    .ant-menu-item-selected {
      background: var(--color-sidebar-active);
      border-left: 3px solid var(--color-primary) !important;
      border-radius: 0 6px 6px 0;
      .ant-menu-item-icon,
      .ant-menu-item-icon i,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: var(--color-sidebar-active-text) !important;
      }
    }
  }
  .ant-menu-submenu-selected > .ant-menu-submenu-title {
    background: var(--color-sidebar-sub-active);
    .ant-menu-item-icon,
    .ant-menu-item-icon i,
    .ant-menu-title-content,
    .ant-menu-submenu-arrow { color: var(--color-sidebar-active-text) !important; }
  }
  .ant-menu-submenu .ant-menu-submenu-title { color: var(--color-sidebar-text) !important; }
  .ant-menu-light.ant-menu-inline .ant-menu-sub.ant-menu-inline { background: transparent !important; }
  .ant-menu-light:not(.ant-menu-horizontal) .ant-menu-item:not(.ant-menu-item-selected):hover,
  .ant-menu-light:not(.ant-menu-horizontal) .ant-menu-submenu-title:not(.ant-menu-item-selected):hover {
    background: var(--color-sidebar-hover) !important;
  }
  .menu-icon i { color: inherit; }

  /* the user block at the bottom of the sidebar and its menu (Bid-Bison: antd Dropdown, w-275px, radius 12, shadow 0 0 30px rgba(0,0,0,.3)) */
  #kt_aside_footer { position: relative; }
  .rf-user-trigger {
    width: 100%; background: transparent; border: 0; padding: 0; text-align: left; color: inherit; cursor: pointer;
  }
  .rf-user-trigger .rf-user-text { min-width: 0; }
  .rf-user-trigger .rf-user-text span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; }
  .rf-user-avatar {
    width: 50px; height: 50px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
    background: var(--color-primary-soft); color: var(--color-primary); font-weight: 700; font-size: 1.35rem;
  }
  .rf-user-menu {
    /* shown whenever it is rendered: it carries Metronic's .menu-sub class, which is display: none until Metronic's own JS adds .show (we don't load that JS) */
    display: flex; flex-direction: column;
    position: absolute; bottom: calc(100% + 10px); left: 16px; z-index: 1060; width: 275px;
    background: var(--color-surface-raised); border-radius: 12px; box-shadow: 0px 0px 30px rgba(0, 0, 0, 0.3);
    border: 1px solid var(--color-border);
  }
  .rf-user-menu .menu-link {
    display: flex; align-items: center; padding: 0.65rem 1rem; border-radius: 0.65rem; cursor: pointer;
    color: var(--color-text-secondary); text-decoration: none; transition: background 0.15s, color 0.15s;
  }
  .rf-user-menu .menu-link:hover { background: var(--color-hover-bg); color: var(--color-primary); }
  .rf-user-menu .sidebar-sign-out {
    justify-content: center; background: var(--color-surface-muted) !important; border: 1px solid var(--color-border-strong);
    color: var(--color-text-primary) !important; transition: border-color 0.16s ease, color 0.16s ease;
  }
  .rf-user-menu .sidebar-sign-out:hover { border-color: var(--color-primary); }

  /* logo block + fold button (SellerQI: the button beside the logo; under the mark when folded) */
  .rf-aside-logo { position: relative; display: flex; flex-direction: column; align-items: center; padding: 22px 16px 14px; }
  .rf-aside-brand { display: flex; flex-direction: column; align-items: center; }
  .rf-aside-mark { width: 40px; height: 40px; object-fit: contain; }
  .rf-fold-btn, .rf-fold-search {
    width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; flex: none;
    border: 0; border-radius: 8px; background: transparent; color: var(--color-text-muted); cursor: pointer; transition: background .15s, color .15s;
  }
  .rf-fold-btn:hover, .rf-fold-search:hover { background: rgba(255, 255, 255, 0.1); color: var(--color-text-primary); }
  .rf-fold-btn:focus-visible, .rf-fold-search:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 1px; }
  .rf-fold-btn i, .rf-fold-search i { color: inherit; }
  .rf-aside-logo .rf-fold-btn { position: absolute; top: 14px; right: 10px; }

  /* folded: an 80px icon rail */
  #kt_aside { transition: width .2s ease; }
  .rf-aside-folded & #kt_aside { width: 80px; }
  .rf-aside-folded & .rf-aside-logo { padding: 18px 8px 10px; gap: 14px; }
  .rf-aside-folded & .rf-aside-logo .rf-fold-btn { position: static; }
  .rf-aside-search-folded { display: flex; justify-content: center; padding: 0 8px 10px; }
  .rf-aside-folded & .ant-menu-inline-collapsed { width: 100%; }
  .rf-aside-folded & .ant-menu-inline-collapsed > .ant-menu-item,
  .rf-aside-folded & .ant-menu-inline-collapsed > .ant-menu-submenu > .ant-menu-submenu-title {
    padding-inline: 0 !important; padding-left: 0 !important; display: flex; justify-content: center; align-items: center; height: 40px; line-height: 40px; margin-inline: 0; width: 100%;
  }
  .rf-aside-folded & .ant-menu-inline-collapsed .ant-menu-title-content,
  .rf-aside-folded & .ant-menu-inline-collapsed .ant-menu-submenu-arrow { display: none !important; }
  .rf-aside-folded & .ant-menu-inline-collapsed .menu-icon { margin: 0 !important; position: static !important; transform: none !important; min-width: 0 !important; width: auto !important; }
  .rf-aside-folded & .ant-menu-inline-collapsed > .ant-menu-submenu > .ant-menu-submenu-title { justify-content: center !important; padding-inline-end: 0 !important; }
  .rf-aside-folded & #kt_aside_menu { padding-left: 8px !important; padding-right: 8px !important; }
  .rf-aside-folded & #kt_aside_footer { padding-left: 0 !important; padding-right: 0 !important; display: flex; justify-content: center; }
  .rf-aside-folded & .rf-user-trigger { width: auto; justify-content: center; }
  .rf-aside-folded & .rf-user-text, .rf-aside-folded & .rf-user-gear { display: none !important; }
  .rf-aside-folded & .rf-user-menu { position: fixed; left: 90px; bottom: 24px; }
`;
