import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, Tooltip, type MenuProps } from 'antd';
import { useDropdown } from '../lib/bootstrapBehaviour';
import { Logo } from './Logo';
import { SidebarWrapper } from './shell/ShellStyle';
import { Footer } from './shell/Footer';

export interface NavItem { key: string; to: string; /** Keenicons name, e.g. "ki-element-11" */ icon: string; label: string }
/**
 * A group of menu items. Bid-Bison has no section headings: a plain section's items are listed one after the other;
 * a section with `group` becomes one collapsible menu entry (title + icon) with its items under it.
 */
export interface NavSection { title: string; items: NavItem[]; group?: { icon: string } }
export interface ShellUser { name: string; email?: string; /** a small tag under the name, e.g. "Admin" */ role?: { label: string; tone: 'red' | 'blue' } }
export interface UserMenuItem { to: string; icon: string; label: string }
export interface HeaderAction { to: string; label: string; icon: ReactNode }

export interface AppShellProps {
  sections: NavSection[];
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
  /** where the footer's Support link goes (none: no link) */
  supportTo?: string;
  /** called with a menu item's address when the pointer or the keyboard reaches it, so that page's code can load before the click */
  onPrefetch?: (to: string) => void;
  children: ReactNode;
}

const menuIcon = (icon: string) => <span className="menu-icon"><i className={`ki-outline ${icon} fs-1`} aria-hidden="true" /></span>;
const bullet = <span className="menu-bullet"><span className="bullet bullet-dot" /></span>;

/**
 * The page frame of both apps, built like Bid-Bison's (modules/pages/index.tsx + modules/layout): a fixed 300px sidebar (logo block, menu, user block with its menu),
 * a floating 70px header with the page title and round icon buttons, the page, and the footer. See docs/BIDBISON_UI_SPEC.md section 5.
 * It knows nothing about who is signed in or what the menu contains: the admin and the customer layout pass that in.
 */
export function AppShell({ sections, active, brandTo, titleFor, user, userMenu, headerActions = [], supportTo, onPrefetch, children }: AppShellProps) {
  const { pathname } = useLocation();
  const menu = useDropdown<HTMLDivElement>();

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
    <div className="page d-flex flex-row flex-column-fluid">
      <SidebarWrapper>
        <aside id="kt_aside" className="aside pb-9" aria-label="Main navigation" style={{ backgroundColor: 'var(--color-sidebar-bg)', borderRight: '1px solid var(--color-border)' }}>
          <div
            id="kt_aside_logo"
            className="aside-logo flex-column-auto px-9 mb-9 py-5 text-center justify-content-center d-block mx-6"
            style={{ background: 'var(--color-surface)', borderRadius: '0px 0px 30px 30px', border: '1px solid var(--color-border)', boxShadow: '0 0 40px rgba(0,0,0,0.4)' }}
          >
            <Link to={brandTo} aria-label="Refunzo home" className="d-inline-block jello-horizontal"><Logo width="146px" /></Link>
          </div>

          <div id="kt_aside_menu" className="aside-menu flex-column-fluid px-3 mb-9" style={{ overflowY: 'auto', height: 'calc(100vh - 260px)' }}>
            <nav className="w-100" aria-label="Menu">
              <Menu mode="inline" selectedKeys={active ? [active] : []} defaultOpenKeys={openKeys} items={items} />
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
              <span className="btn btn-sm btn-icon btn-active-color-primary me-n2" aria-hidden="true"><i className="ki-outline ki-setting-2 fs-1 text-white" /></span>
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
          style={{ zIndex: 100, position: 'fixed', left: '320px', right: '20px', top: 0, borderRadius: '0px 0px 20px 20px', background: 'var(--color-app-bg)', alignItems: 'center', border: '1px solid var(--color-border)' }}
        >
          <div id="kt_header_container" className="container-fluid d-flex flex-stack flex-wrap gap-4">
            <div className="page-title d-flex align-items-center flex-wrap me-lg-2">
              <h1 className="d-flex flex-column fw-bold fs-3 mb-0 me-4" style={{ textTransform: 'capitalize', color: 'var(--color-text-primary)' }}>{title}</h1>
            </div>
            <div className="d-flex align-items-center flex-shrink-0">
              {headerActions.map((a) => (
                <div key={a.to} className="d-flex align-items-center ms-3 ms-lg-4">
                  <Tooltip title={a.label} placement="left">
                    <Link to={a.to} aria-label={a.label} className="rf-header-btn">{a.icon}</Link>
                  </Tooltip>
                </div>
              ))}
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
