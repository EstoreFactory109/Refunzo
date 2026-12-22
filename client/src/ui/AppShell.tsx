import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, Tooltip, type MenuProps } from 'antd';
import { useDropdown } from '../lib/bootstrapBehaviour';
import { Logo } from './Logo';
import { PoweredBy } from './PoweredBy';
import { SidebarWrapper } from './shell/ShellStyle';
import { Footer } from './shell/Footer';
import { NavSearch, type SearchEntry } from './shell/NavSearch';

export interface NavItem { key: string; to: string; /** Keenicons name, e.g. "ki-element-11" */ icon: string; label: string }
/**
 * A group of menu items. Bid-Bison has no section headings: a plain section's items are listed one after the other;
 * a section with `group` becomes one collapsible menu entry (title + icon) with its items under it.
 */
export interface NavSection { title: string; items: NavItem[]; group?: { icon: string } }
export interface ShellUser { name: string; email?: string; /** a small tag under the name, e.g. "Admin" */ role?: { label: string; tone: 'red' | 'blue' } }
export interface UserMenuItem { to: string; icon: string; label: string }
/** `to`: a page of this app; `href`: a page elsewhere (eStore Factory's account page), opened in the same tab. */
export interface HeaderAction { to: string; label: string; icon: ReactNode; href?: string }

export interface AppShellProps {
  sections: NavSection[];
  /** what the sidebar search can find (SellerQI's page search); none: no search box */
  searchEntries?: readonly SearchEntry[];
  /** key of the open page's menu item (null / undefined: none) */
  active?: string | null;
  /** where the logo links to */
  brandTo: string;
  /** page title for pages that have no menu item (Profile, Help ...); otherwise the active item's label is the title */
  titleFor?: (pathname: string) => string | undefined;
  user: ShellUser;
  userMenu: UserMenuItem[];
  /** round icon buttons on the right of the header (Bid-Bison: notifications bell, profile) */
  headerActions?: HeaderAction[];
  /** anything else in the header's icon row (Refunzo: the eStore Factory tools menu) */
  headerExtra?: ReactNode;
  /** where headerExtra sits among headerActions (an index; none: after all of them) */
  headerExtraAt?: number;
  /** where the footer's Support link goes (none: no link) */
  supportTo?: string;
  /** called with a menu item's address when the pointer or the keyboard reaches it, so that page's code can load before the click */
  onPrefetch?: (to: string) => void;
  children: ReactNode;
}

const menuIcon = (icon: string) => <span className="menu-icon"><i className={`ki-outline ${icon} fs-1`} aria-hidden="true" /></span>;
const bullet = <span className="menu-bullet"><span className="bullet bullet-dot" /></span>;

/** the sidebar's open / folded state, remembered per browser (SellerQI: sellerqi_sidebar_collapsed) */
const FOLDED_KEY = 'refunzo_sidebar_collapsed';
const readFolded = () => { try { return window.localStorage.getItem(FOLDED_KEY) === '1'; } catch { return false; } };

/**
 * The page frame of both apps, built like Bid-Bison's (modules/pages/index.tsx + modules/layout): a fixed 300px sidebar (logo block, menu, user block with its menu),
 * a floating 70px header with the page title and round icon buttons, the page, and the footer. See docs/BIDBISON_UI_SPEC.md section 5.
 * It knows nothing about who is signed in or what the menu contains: the admin and the customer layout pass that in.
 */
export function AppShell({ sections, searchEntries, active, brandTo, titleFor, user, userMenu, headerActions = [], headerExtra, headerExtraAt, supportTo, onPrefetch, children }: AppShellProps) {
  const { pathname } = useLocation();
  const menu = useDropdown<HTMLDivElement>();
  const [folded, setFolded] = useState(readFolded);
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(false);

  useEffect(() => { try { window.localStorage.setItem(FOLDED_KEY, folded ? '1' : '0'); } catch { /* storage blocked: just not remembered */ } }, [folded]);
  // the folded sidebar's search icon opens the sidebar, then puts the cursor in the search box
  useEffect(() => { if (focusSearch && !folded) { searchRef.current?.focus(); setFocusSearch(false); } }, [focusSearch, folded]);

  const current = sections.flatMap((s) => s.items).find((i) => i.key === active);
  const title = titleFor?.(pathname) ?? current?.label ?? '';
  const initial = (user.name || user.email || '?').trim().charAt(0).toUpperCase();

  useEffect(() => { window.scrollTo?.(0, 0); }, [pathname]);

  const link = (i: NavItem) => (
    <Link to={i.to} aria-label={i.label} aria-current={active === i.key ? 'page' : undefined} onMouseEnter={() => onPrefetch?.(i.to)} onFocus={() => onPrefetch?.(i.to)}>
      {i.label}
    </Link>
  );
  const items: MenuProps['items'] = sections.flatMap((s): NonNullable<MenuProps['items']> => {
    if (s.items.length === 0) return [];
    if (s.group) return [{ key: `group:${s.title}`, icon: menuIcon(s.group.icon), label: s.title, children: s.items.map((i) => ({ key: i.key, icon: bullet, label: link(i) })) }];
    return s.items.map((i) => ({ key: i.key, icon: menuIcon(i.icon), label: link(i) }));
  });
  const openKeys = sections.filter((s) => s.group && s.items.length > 0).map((s) => `group:${s.title}`);

  return (
    <div className={`page d-flex flex-row flex-column-fluid${folded ? ' rf-aside-folded' : ''}`}>
      <SidebarWrapper>
        <aside id="kt_aside" className="aside pb-9" aria-label="Main navigation" style={{ backgroundColor: 'var(--color-sidebar-bg)', borderRight: '1px solid var(--color-border)' }}>
          <div id="kt_aside_logo" className="aside-logo rf-aside-logo flex-column-auto">
            {folded ? (
              <Link to={brandTo} aria-label="Refunzo home" className="d-inline-block jello-horizontal"><img src="/app/images/refunzo_icon.png" alt="" className="rf-aside-mark" /></Link>
            ) : (
              <div className="rf-aside-brand">
                <Link to={brandTo} aria-label="Refunzo home" className="d-inline-block jello-horizontal"><Logo width="146px" /></Link>
                <PoweredBy className="rf-aside-powered" />
              </div>
            )}
            <Tooltip title={folded ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
              <button type="button" className="rf-fold-btn" aria-label={folded ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!folded} aria-controls="kt_aside_menu" onClick={() => setFolded((f) => !f)}>
                <i className={`ki-outline ${folded ? 'ki-right-square' : 'ki-left-square'} fs-2`} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>

          {searchEntries && (folded ? (
            <div className="rf-aside-search-folded">
              <Tooltip title="Search" placement="right">
                <button type="button" className="rf-fold-search" aria-label="Search pages" onClick={() => { setFolded(false); setFocusSearch(true); }}>
                  <i className="ki-outline ki-magnifier fs-2" aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
          ) : (
            <NavSearch ref={searchRef} entries={searchEntries} />
          ))}

          <div id="kt_aside_menu" className="aside-menu flex-column-fluid px-3 mb-9" style={{ overflowY: 'auto', minHeight: 0, flex: '1 1 0' }}>
            <nav className="w-100" aria-label="Menu">
              {/* remounted on fold / unfold: folded, no group fly-out opens by itself; unfolded, the groups are open again */}
              <Menu key={folded ? 'folded' : 'open'} mode="inline" inlineCollapsed={folded} selectedKeys={active ? [active] : []} defaultOpenKeys={folded ? [] : openKeys} items={items} />
            </nav>
          </div>

          <div id="kt_aside_footer" className="aside-footer flex-column-auto px-4" ref={menu.rootRef}>
            <button type="button" className="rf-user-trigger d-flex flex-stack" aria-haspopup="menu" aria-expanded={menu.open} aria-label="User menu" onClick={menu.toggle}>
              <span className="d-flex align-items-center">
                <span className="rf-user-avatar" aria-hidden="true">{initial}</span>
                <span className="ms-3 rf-user-text">
                  <span className="fw-bold text-gray-800 fs-5">{user.name}</span>
                  {user.email && <span className="fw-semibold text-gray-500 fs-7">{user.email}</span>}
                </span>
              </span>
              <span className="btn btn-sm btn-icon btn-active-color-primary me-n2 rf-user-gear" aria-hidden="true"><i className="ki-outline ki-setting-2 fs-1 text-white" /></span>
            </button>
            {menu.open && (
              <div className="rf-user-menu menu menu-sub menu-column menu-rounded fw-semibold py-4 fs-6" role="menu" aria-label="User menu" onClick={menu.close}>
                <div className="menu-item px-3">
                  <div className="menu-content d-flex align-items-center px-3">
                    <span className="rf-user-avatar" aria-hidden="true">{initial}</span>
                    <div className="ms-3" style={{ minWidth: 0 }}>
                      <div className="fw-bold text-gray-800 fs-5">{user.name}</div>
                      {user.email && <div className="fw-semibold text-gray-500 fs-7 popoverActionIconSingleLine">{user.email}</div>}
                      {user.role && <span className={`badge ${user.role.tone === 'red' ? 'badge-light-primary' : 'badge-light-info'} fs-8 mt-1`}>{user.role.label}</span>}
                    </div>
                  </div>
                </div>
                {userMenu.map((m, i) => (
                  <div key={m.to}>
                    <div className="separator my-2" />
                    <div className="menu-item px-5 my-1">
                      <Link to={m.to} role="menuitem" className={`menu-link px-5${i === userMenu.length - 1 ? ' sidebar-sign-out' : ''}`}>
                        <i className={`ki-outline ${m.icon} fs-3 me-2`} aria-hidden="true" />{m.label}
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </SidebarWrapper>

      <div id="kt_wrapper" className="wrapper d-flex flex-column flex-row-fluid">
        <header
          id="kt_header"
          className="header"
          style={{ zIndex: 100, position: 'fixed', left: folded ? '100px' : '320px', transition: 'left .2s ease', right: '20px', top: 0, borderRadius: '0px 0px 20px 20px', background: 'var(--color-app-bg)', alignItems: 'center', border: '1px solid var(--color-border)' }}
        >
          <div id="kt_header_container" className="container-fluid d-flex flex-stack flex-wrap gap-4">
            <div className="page-title d-flex align-items-center flex-wrap me-lg-2">
              <h1 className="d-flex flex-column fw-bold fs-3 mb-0 me-4" style={{ textTransform: 'capitalize', color: 'var(--color-text-primary)' }}>{title}</h1>
            </div>
            <div className="d-flex align-items-center flex-shrink-0">
              {headerActions.map((a, i) => (
                <Fragment key={a.to}>
                  {headerExtra && i === headerExtraAt && <div className="d-flex align-items-center ms-3 ms-lg-4">{headerExtra}</div>}
                  <div className="d-flex align-items-center ms-3 ms-lg-4">
                    <Tooltip title={a.label} placement="left">
                      {a.href
                        ? <a href={a.href} aria-label={a.label} className="rf-header-btn">{a.icon}</a>
                        : <Link to={a.to} aria-label={a.label} className="rf-header-btn">{a.icon}</Link>}
                    </Tooltip>
                  </div>
                </Fragment>
              ))}
              {headerExtra && !(headerExtraAt != null && headerExtraAt < headerActions.length) && <div className="d-flex align-items-center ms-3 ms-lg-4">{headerExtra}</div>}
            </div>
          </div>
        </header>

        <div id="kt_content" className="content d-flex flex-column flex-column-fluid">
          <div id="kt_content_container" className="container-fluid ux-page fadeInLeftAllPage" key={pathname}>{children}</div>
        </div>
        <Footer supportTo={supportTo} />
      </div>
    </div>
  );
}
