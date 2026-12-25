import type { SearchEntry } from '../ui/shell/NavSearch';

/** What the sidebar search finds in the back office (see ../searchablePages.ts). Paths are inside /admin. `adminOnly`: offered to admins only, as in the menu. */
export const ADMIN_SEARCH: readonly (SearchEntry & { adminOnly?: boolean })[] = [
  { label: 'Dashboard', hint: 'Page', path: '/dashboard', keywords: ['home', 'overview', 'summary', 'earnings', 'chart', 'totals'] },
  { label: 'Persons', hint: 'Page', path: '/persons', keywords: ['clients', 'customers', 'users', 'sellers', 'accounts', 'reset password', 'people'] },
  { label: 'Notifications', hint: 'Page', path: '/home', keywords: ['alerts', 'messages', 'send notification', 'announcements'] },
  { label: 'Customer Queries', hint: 'Page', path: '/tickets', keywords: ['tickets', 'support', 'queries', 'questions', 'help desk'] },
  { label: 'Payments', hint: 'Page', path: '/payments', keywords: ['billing', 'invoices', 'charges', 'stripe', 'paid'] },
  { label: 'Shipments', hint: 'Reconciliation', path: '/shipments', keywords: ['inbound', 'fba shipments', 'shortage', 'shipment discrepancy'] },
  { label: 'Lost Inventory', hint: 'Reconciliation', path: '/lost', keywords: ['lost', 'missing units', 'warehouse lost'] },
  { label: 'Disposed Inventory', hint: 'Reconciliation', path: '/disposed', keywords: ['disposed', 'removal', 'destroyed'] },
  { label: 'Missing Inventory', hint: 'Reconciliation', path: '/missing', keywords: ['missing', 'not received', 'returns not received'] },
  { label: 'Damaged Inventory', hint: 'Reconciliation', path: '/damaged', keywords: ['damaged', 'broken', 'warehouse damaged'] },
  { label: 'Underpaid Reimbursements', hint: 'Reconciliation', path: '/underpaid', keywords: ['underpaid', 'reimbursement', 'short paid'] },
  { label: 'Fees Reconciliation', hint: 'Reconciliation', path: '/fees', keywords: ['fees', 'fba fees', 'overcharged', 'fee protector'] },
  { label: 'Returns, Removals & Storage', hint: 'Reconciliation', path: '/otherclaims', keywords: ['customer returns', 'refund not returned', 'removal order', 'storage fees'] },
  { label: 'Access Configuration', hint: 'Page', path: '/backendpersontokensaccess', keywords: ['access', 'permissions', 'staff', 'tokens', 'roles'], adminOnly: true },
  { label: 'Profile', hint: 'Page', path: '/profile', keywords: ['password', 'change password', 'my account', 'name', 'email'] },
];
