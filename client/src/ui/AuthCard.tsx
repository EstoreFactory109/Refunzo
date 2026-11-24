import type { ReactNode } from 'react';
import { Logo } from './Logo';

/** The sign-in family of pages (sign in, forgot / reset password): one centred card on the dark page, logo, title, short text. */
export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-auth">
      <div className="ui-auth-card">
        <Logo width="150px" className="ui-auth-logo" />
        <h1 className="ui-auth-title">{title}</h1>
        {subtitle && <p className="ui-auth-sub">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}
