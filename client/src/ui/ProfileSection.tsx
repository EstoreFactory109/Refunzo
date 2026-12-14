import type { ReactNode } from 'react';

/**
 * Bid-Bison's Settings → Profile block: a red gradient header band (round icon, white title, light subtitle) on top of a card body.
 * See docs/BIDBISON_UI_SPEC.md section 7.4.
 */
export function ProfileSection({ title, subtitle, icon, children }: { title: string; subtitle?: string; icon: string; children: ReactNode }) {
  return (
    <section className="rf-profile-section">
      <div className="rf-profile-band">
        <span className="rf-profile-icon"><i className={`ki-outline ${icon}`} aria-hidden="true" /></span>
        <div>
          <h3 className="rf-profile-title">{title}</h3>
          {subtitle && <p className="rf-profile-sub">{subtitle}</p>}
        </div>
      </div>
      <div className="rf-profile-body">{children}</div>
    </section>
  );
}
