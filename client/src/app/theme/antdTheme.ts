import { theme, type ThemeConfig } from 'antd';
import { brand, font, tokens } from './tokens';

/** Bid-Bison's antd theme (client/src/app/theme/antdTheme.tsx), dark only. No per-component overrides: GlobalStyle does those. */
export const antdTheme: ThemeConfig = {
  token: {
    fontFamily: font.family,
    colorPrimary: brand.primary,
    colorPrimaryHover: brand.primaryHover,
    colorPrimaryActive: brand.primaryActive,
    colorBgBase: tokens.appBg,
    colorBgContainer: tokens.surface,
    colorBgElevated: tokens.surfaceRaised,
    colorBorder: tokens.border,
    colorBorderSecondary: tokens.borderStrong,
    colorText: tokens.textPrimary,
    colorTextSecondary: tokens.textSecondary,
    colorTextTertiary: tokens.textMuted,
    colorTextDisabled: tokens.textDisabled,
    colorSuccess: brand.success,
    colorWarning: brand.warning,
    colorError: brand.error,
    colorInfo: brand.info,
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 4,
  },
  algorithm: theme.darkAlgorithm,
};
