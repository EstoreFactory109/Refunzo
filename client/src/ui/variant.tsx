import { createContext, useContext } from 'react';

/**
 * Which look the shared components (DataGrid, ErrorBanner, Modal …) use. The admin panel provides 'modern' (AdminShell); the customer app has no provider, so it keeps
 * the 'classic' look until it is redesigned too.
 */
export type UiVariant = 'classic' | 'modern';
export const UiVariantContext = createContext<UiVariant>('classic');
export const useUiVariant = (): UiVariant => useContext(UiVariantContext);
