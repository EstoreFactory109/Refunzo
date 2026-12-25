import type { Loaders } from '../lib/prefetch';

/** The code of each back-office page (see src/routeLoaders.ts). The seven reconciliation pages share one chunk. */
export const adminLoaders = {
  'forgot-password': () => import('./pages/ForgotPassword'),
  'reset-password': () => import('./pages/ResetPassword'),
  logout: () => import('./pages/LogOut'),
  dashboard: () => import('./pages/Dashboard'),
  home: () => import('./pages/Notifications'),
  persons: () => import('./pages/Persons'),
  shipments: () => import('./pages/reconciliation').then((m) => ({ default: m.Shipments })),
  lost: () => import('./pages/reconciliation').then((m) => ({ default: m.LostInventory })),
  disposed: () => import('./pages/reconciliation').then((m) => ({ default: m.DisposedInventory })),
  missing: () => import('./pages/reconciliation').then((m) => ({ default: m.MissingInventory })),
  damaged: () => import('./pages/reconciliation').then((m) => ({ default: m.DamagedInventory })),
  underpaid: () => import('./pages/reconciliation').then((m) => ({ default: m.UnderpaidReimbursements })),
  fees: () => import('./pages/reconciliation').then((m) => ({ default: m.Fees })),
  otherclaims: () => import('./pages/reconciliation').then((m) => ({ default: m.OtherClaims })),
  tickets: () => import('./pages/Tickets'),
  edittickets: () => import('./pages/EditTickets'),
  payments: () => import('./pages/Payments'),
  backendpersontokensaccess: () => import('./pages/BackendPersonTokensAccess'),
  profile: () => import('./pages/Profile'),
} satisfies Loaders;
