import type { Loaders } from './lib/prefetch';

/** The code of each customer page, loaded when it is needed (React.lazy in App.tsx), or earlier when the start-up, a hover or an idle moment asks (lib/prefetch). */
export const appLoaders = {
  home: () => import('./pages/Home'),
  redirect: () => import('./pages/Redirect'),
  results: () => import('./pages/Results'),
  confirmation: () => import('./pages/Confirmation'),
  paymentconfirm: () => import('./pages/PaymentConfirm'),
  logout: () => import('./pages/LogOut'),
  'forgot-password': () => import('./pages/ForgotPassword'),
  'reset-password': () => import('./pages/ResetPassword'),
  dashboard: () => import('./pages/Dashboard'),
  cases: () => import('./pages/Cases'),
  shipments: () => import('./pages/Shipments'),
  fees: () => import('./pages/FeeProtector'),
  costs: () => import('./pages/ProductCosts'),
  reports: () => import('./pages/Reports'),
  settings: () => import('./pages/Settings'),
  tickets: () => import('./pages/Tickets'),
  edittickets: () => import('./pages/EditTickets'),
  notifications: () => import('./pages/Notifications'),
  profile: () => import('./pages/Password'),
  help: () => import('./pages/Help'),
} satisfies Loaders;
