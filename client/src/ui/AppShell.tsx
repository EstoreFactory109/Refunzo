import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useDropdown } from '../lib/bootstrapBehaviour';
import { Logo } from './Logo';

export interface NavItem { key: string; to: string; icon: string; label: string }
export interface NavSection { title: string; items: NavItem[] }
export interface ShellUser { name: string; email?: string; /** a small chip under the name, e.g. "Admin" */ role?: { label: string; tone: 'red' | 'blue' } }
export interface UserMenuItem { to: string; icon: string; label: string }

export interface AppShellProps {
  sections: NavSection[];
  /** key of the open page's menu item (null / undefined: none) */
  active?: string | null;
  /** where the logo links to */
  brandTo: string;
  /** first part of the breadcrumb, e.g. "Back office" */
  rootLabel: string;
  /** breadcrumb label for pages that have no menu item (profile, help ...) */
  crumbFor?: (pathname: string) => string | undefined;
  user: ShellUser;
  userMenu: UserMenuItem[];
  /** extra top-bar content before the user menu (e.g. a notifications bell) */
  topbarExtra?: ReactNode;
  /** localStorage key of the "sidebar collapsed" choice */
  storageKey: string;
  /** called with a menu item's address when the pointer or the keyboard reaches it, so that page's code can load before the click */
  onPrefetch?: (to: string) => void;
  children: ReactNode;
}

/** the heading the top bar shows for the open page, so a page header with the same words can step back (see PageHeader) */
export const ShellCrumbContext = createContext<string | undefined>(undefined);
export const useShellCrumb = (): string | undefined => useContext(ShellCrumbContext);

const readCollapsed = (key: string): boolean => { try { return window.localStorage.getItem(key) === '1'; } catch { return false; } };
const writeCollapsed = (key: string, v: boolean) => { try { window.localStorage.setItem(key, v ? '1' : '0'); } catch { /* private window: the choice just is not remembered */ } };

/**
 * The page frame of both apps: collapsible sectioned sidebar (a drawer on small screens, label tooltips when collapsed), top bar with breadcrumb and user menu,
 * animated page area. It knows nothing about who is signed in or what the menu contains: the admin and the customer layout pass that in.
 */
export function AppShell({ sections, active, brandTo, rootLabel, crumbFor, user, userMenu, topbarExtra, storageKey, onPrefetch, children }: AppShellProps) {
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(() => readCollapsed(storageKey));
  const [drawer, setDrawer] = useState(false);
  const menu = useDropdown<HTMLDivElement>();
  const content = useRef<HTMLDivElement>(null);
  /** label tooltip of the collapsed sidebar: fixed-position, outside the (clipping) menu list */
  const [tip, setTip] = useState<{ label: string; y: number } | null>(null);
  const showTip = (label: string) => (e: { currentTarget: HTMLElement }) => { if (collapsed) { const r = e.currentTarget.getBoundingClientRect(); setTip({ label, y: r.top + r.height / 2 }); } };
  const hideTip = () => setTip(null);

  const current = sections.flatMap((s) => s.items).find((i) => i.key === active);
  const crumb = crumbFor?.(pathname) ?? current?.label; // a page-specific crumb (Profile, Help ...) beats the highlight a previous page left behind
  const initial = (user.name || user.email || '?').trim().charAt(0).toUpperCase();

  useEffect(() => { setDrawer(false); content.current?.scrollTo?.(0, 0); }, [pathname]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);
  useEffect(() => { if (!collapsed) setTip(null); }, [collapsed]);

  const toggleCollapsed = () => setCollapsed((c) => { writeCollapsed(storageKey, !c); return !c; });

  return (
    <div className="ux-shell">
      <aside className={`ux-sidebar${collapsed ? ' is-collapsed' : ''}${drawer ? ' is-open' : ''}`} aria-label="Main navigation">
        <div className="ux-brand">
          <Link to={brandTo} aria-label="Refunzo home">
            <Logo width="128px" />
            <img className="ux-logo-icon" src="/app/images/refunzo_icon.png" alt="" />
          </Link>
        </div>
        <nav className="ux-nav">
          {sections.map((section) => (section.items.length === 0 ? null : (
            <div key={section.title}>
              <div className="ux-nav-section">{section.title}</div>
              {section.items.map((i) => (
                <Link key={i.key} to={i.to} className={`ux-nav-item${active === i.key ? ' is-active' : ''}`} aria-label={i.label} onMouseEnter={(e) => { onPrefetch?.(i.to); showTip(i.label)(e); }} onMouseLeave={hideTip} onFocus={(e) => { onPrefetch?.(i.to); showTip(i.label)(e); }} onBlur={hideTip} aria-current={active === i.key ? 'page' : undefined}>
                  <i className={`fa ${i.icon} ux-nav-icon`} aria-hidden="true" />
                  <span className="ux-nav-label">{i.label}</span>
                </Link>
              ))}
            </div>
          )))}
        </nav>
        <div className="ux-sidebar-foot">
          <button type="button" className="btn ux-collapse-btn" onClick={toggleCollapsed} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} aria-expanded={!collapsed}>
            <i className="fa fa-angle-double-left" aria-hidden="true" /><span>Collapse</span>
          </button>
        </div>
      </aside>
      {collapsed && tip && <div className="ux-tip" role="tooltip" style={{ top: tip.y }}>{tip.label}</div>}
      <div className={`ux-overlay${drawer ? ' is-open' : ''}`} onClick={() => setDrawer(false)} aria-hidden="true" />

      <div className="ux-main">
        <header className="ux-topbar">
          <div className="ux-topbar-left">
            <button type="button" className="btn ux-burger" aria-label="Open menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><i className="fa fa-bars" aria-hidden="true" /></button>
            <div className="ux-crumb"><span className="ux-crumb-root">{rootLabel}</span>{crumb && <><span className="ux-crumb-sep"> &nbsp;/&nbsp; </span><strong>{crumb}</strong></>}</div>
          </div>
          <div className="ux-topbar-right">
            {topbarExtra}
            <div className="ux-user" ref={menu.rootRef}>
              <button type="button" className="btn ux-user-btn" aria-haspopup="menu" aria-expanded={menu.open} aria-label="User menu" onClick={menu.toggle}>
                <span className="ux-avatar" aria-hidden="true">{initial}</span>
                <span className="ux-user-name">{user.name}</span>
                <i className="fa fa-chevron-down ux-user-caret" aria-hidden="true" />
              </button>
              <div className={`ux-menu${menu.open ? ' is-open' : ''}`} role="menu" onClick={menu.close}>
                <div className="ux-menu-head">
                  <div style={{ fontWeight: 700 }}>{user.name}</div>
                  {user.email && <div className="small">{user.email}</div>}
                  {user.role && <div style={{ marginTop: 8 }}><span className={`ui-chip ${user.role.tone === 'red' ? 'tone-red' : 'tone-blue'}`}>{user.role.label}</span></div>}
                </div>
                {userMenu.map((m) => <Link key={m.to} to={m.to} role="menuitem"><i className={`fa ${m.icon}`} aria-hidden="true" /> {m.label}</Link>)}
              </div>
            </div>
          </div>
        </header>
        <div className="ux-content" ref={content}>
          <div className="ux-page" key={pathname}><ShellCrumbContext.Provider value={crumb}>{children}</ShellCrumbContext.Provider></div>
        </div>
        <footer className="ux-footer"><span>© {new Date().getFullYear()} Refunzo</span><span className="ux-footer-dot" aria-hidden="true" /><span>by eStore Factory</span></footer>
      </div>
    </div>
  );
}
