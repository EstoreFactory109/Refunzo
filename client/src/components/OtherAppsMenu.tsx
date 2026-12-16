import { AppstoreOutlined, RightOutlined } from '@ant-design/icons';
import { Dropdown, Tooltip } from 'antd';
import { useState } from 'react';
import { useSession } from '../state/session';

/**
 * A grid button in the header for eStore Factory customers: a small window "Our other tools" with the Amazon Ads Automation Tool
 * (named as on eStore Factory's services page) and "See all tools". Both go to eStore Factory's services page in the same tab, where the
 * tool is opened or started. Hidden for everyone else (and on older servers that do not send the services page).
 */
export function OtherAppsMenu() {
  const { esf } = useSession();
  const [open, setOpen] = useState(false);
  const servicesUrl = esf?.servicesUrl;
  if (!servicesUrl) return null;
  const tools = [{ name: 'Amazon Ads Automation Tool', logo: '/images/bidbison_icon.png' }];

  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      trigger={['click']}
      placement="bottomRight"
      popupRender={() => (
        <div role="menu" aria-label="Our other tools" className="rf-apps-menu">
          <div className="rf-apps-menu-head">Our other tools</div>
          <div className="rf-apps-menu-list">
            {tools.map((t) => (
              <a key={t.name} href={servicesUrl} role="menuitem" className="rf-apps-menu-item" onClick={() => setOpen(false)}>
                <span className="rf-apps-menu-logo"><img src={t.logo} alt="" /></span>
                <span className="rf-apps-menu-name">{t.name}</span>
                <RightOutlined style={{ fontSize: 11, color: 'var(--color-text-disabled)' }} />
              </a>
            ))}
          </div>
          <a href={servicesUrl} role="menuitem" className="rf-apps-menu-all" onClick={() => setOpen(false)}>See all tools</a>
          <style>{`
            .rf-apps-menu { width: 272px; overflow: hidden; border-radius: 10px; border: 1px solid var(--color-border); background: var(--color-surface-raised, #fff); box-shadow: 0 0 30px rgba(0,0,0,.25); }
            .rf-apps-menu-head { padding: 12px 16px; border-bottom: 1px solid var(--color-border); font-size: 13px; font-weight: 700; color: var(--color-text-primary); }
            .rf-apps-menu-list { padding: 8px; display: flex; flex-direction: column; gap: 4px; }
            .rf-apps-menu-item { display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 8px; color: var(--color-text-primary); text-decoration: none; }
            .rf-apps-menu-item:hover, .rf-apps-menu-all:hover { background: var(--color-hover-bg, rgba(0,0,0,.04)); }
            .rf-apps-menu-logo { display: flex; align-items: center; justify-content: center; flex: none; width: 40px; height: 40px; padding: 6px; border-radius: 8px; background: #fff; border: 1px solid var(--color-border); }
            .rf-apps-menu-logo img { width: 100%; height: 100%; object-fit: contain; }
            .rf-apps-menu-name { flex: 1; font-size: 14px; font-weight: 600; }
            .rf-apps-menu-all { display: block; padding: 10px 16px; border-top: 1px solid var(--color-border); font-size: 13px; font-weight: 600; text-align: center; text-decoration: none; }
          `}</style>
        </div>
      )}
    >
      <Tooltip title="Our other tools" placement="left">
        <button type="button" aria-label="Our other tools" aria-haspopup="menu" aria-expanded={open} className="rf-header-btn">
          <AppstoreOutlined style={{ fontSize: 16 }} />
        </button>
      </Tooltip>
    </Dropdown>
  );
}
