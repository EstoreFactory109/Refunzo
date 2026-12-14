/**
 * Design tokens, copied from Bid-Bison (client/src/app/theme/tokens.tsx) so Refunzo looks the same.
 * Refunzo is dark only: the light set is not used. See docs/BIDBISON_UI_SPEC.md section 2.
 */
export const brand = {
  primary: '#E5484D',
  primaryHover: '#DC3E42',
  primaryActive: '#B92B31',
  success: '#12B76A',
  warning: '#F79009',
  error: '#E5484D',
  info: '#2E90FA',
};

export const tokens = {
  appBg: '#0E1116',
  surface: '#151922',
  surfaceRaised: '#1B202A',
  surfaceMuted: '#242A35',
  border: '#2E3542',
  borderStrong: '#3A4352',
  textPrimary: '#F8FAFC',
  textSecondary: '#D5DAE1',
  textMuted: '#9AA4B2',
  textDisabled: '#6F7887',
  primarySoft: 'rgba(229, 72, 77, 0.12)',
  primarySoftStrong: 'rgba(229, 72, 77, 0.18)',
  hoverBg: 'rgba(255, 255, 255, 0.06)',
  sidebarBg: '#151922',
  sidebarHover: 'rgba(255, 255, 255, 0.06)',
  sidebarActive: 'rgba(229, 72, 77, 0.12)',
  sidebarSubActive: 'rgba(229, 72, 77, 0.08)',
  sidebarActiveText: '#F8FAFC',
  sidebarText: '#9AA4B2',
};

export const font = {
  family: 'Inter, Helvetica, sans-serif',
  sizes: { xs: '11px', sm: '12px', base: '13px', md: '14px', lg: '16px' },
};

export const radius = { sm: '4px', md: '6px', lg: '8px', xl: '12px' };
export const spacing = { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' };

/** The CSS variables GlobalStyle and the components read (Bid-Bison ThemeContext.applyCssVars). */
export const cssVars: Record<string, string> = {
  '--color-primary': brand.primary,
  '--color-primary-hover': brand.primaryHover,
  '--color-primary-active': brand.primaryActive,
  '--color-primary-soft': tokens.primarySoft,
  '--color-app-bg': tokens.appBg,
  '--color-surface': tokens.surface,
  '--color-surface-raised': tokens.surfaceRaised,
  '--color-surface-muted': tokens.surfaceMuted,
  '--color-border': tokens.border,
  '--color-border-strong': tokens.borderStrong,
  '--color-text-primary': tokens.textPrimary,
  '--color-text-secondary': tokens.textSecondary,
  '--color-text-muted': tokens.textMuted,
  '--color-text-disabled': tokens.textDisabled,
  '--color-hover-bg': tokens.hoverBg,
  '--color-sidebar-bg': tokens.sidebarBg,
  '--color-sidebar-hover': tokens.sidebarHover,
  '--color-sidebar-active': tokens.sidebarActive,
  '--color-sidebar-sub-active': tokens.sidebarSubActive,
  '--color-sidebar-active-text': tokens.sidebarActiveText,
  '--color-sidebar-text': tokens.sidebarText,
};

/** Writes the variables on <body> and marks the page dark for Metronic (Bid-Bison does this in a layout effect). */
export function applyTheme(doc: Document = document): void {
  for (const [name, value] of Object.entries(cssVars)) doc.body.style.setProperty(name, value);
  doc.body.setAttribute('data-theme', 'dark');
  doc.documentElement.setAttribute('data-bs-theme', 'dark');
}
