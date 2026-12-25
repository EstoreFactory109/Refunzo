import type { SearchEntry } from './ui/shell/NavSearch';

/**
 * What the sidebar search finds in the customer app (SellerQI's searchablePages.js): pages, and the tabs a page can open on (`?tab=`).
 * Keywords are the words people use for what they want to do or see. Paths are inside /app.
 */
export const CUSTOMER_SEARCH: readonly SearchEntry[] = [
  { label: 'Dashboard', hint: 'Page', path: '/dashboard', keywords: ['home', 'overview', 'summary', 'expected refund', 'total reimbursements', 'open cases', 'earnings', 'chart'] },
  { label: 'Cases', hint: 'Page', path: '/cases', keywords: ['claims', 'reimbursement cases', 'case status', 'amazon cases', 'refund cases'] },
  { label: 'All Shipments', hint: 'Page', path: '/shipments', keywords: ['shipments', 'inbound', 'fba shipments', 'received', 'shortage', 'shipment discrepancy'] },
  { label: 'Fee Protector', hint: 'Page', path: '/fees', keywords: ['fees', 'fba fees', 'overcharged', 'fee overcharge', 'dimensions', 'weight', 'size tier'] },
  { label: 'Product Costs', hint: 'Page', path: '/costs', keywords: ['cost', 'costs', 'cogs', 'sourcing cost', 'manufacturing cost', 'unit cost', 'product cost'] },
  { label: 'Reports', hint: 'Page', path: '/reports', keywords: ['report', 'download', 'export', 'csv', 'excel', 'monthly report', 'invoice'] },
  { label: 'Integration', hint: 'Page', path: '/settings', keywords: ['settings', 'integration', 'account', 'amazon', 'payments'] },
  { label: 'Payments', hint: 'Integration tab', path: '/settings?tab=creditcard', keywords: ['card', 'credit card', 'billing', 'payment method', 'stripe', 'add card'] },
  { label: 'Add Amazon Accounts', hint: 'Integration tab', path: '/settings?tab=amazonaccount', keywords: ['amazon account', 'connect amazon', 'seller central', 'marketplace', 'region', 'link account'] },
  { label: 'Tickets', hint: 'Page', path: '/tickets', keywords: ['support', 'query', 'help desk', 'contact', 'question', 'create ticket', 'new ticket'] },
  { label: 'Active tickets', hint: 'Tickets tab', path: '/tickets?tab=active', keywords: ['open tickets', 'current tickets', 'pending'] },
  { label: 'Archived tickets', hint: 'Tickets tab', path: '/tickets?tab=archived', keywords: ['closed tickets', 'old tickets', 'resolved', 'archive'] },
  { label: 'Notifications', hint: 'Page', path: '/notifications', keywords: ['alerts', 'messages', 'bell', 'updates'] },
  { label: 'Profile', hint: 'Page', path: '/profile', keywords: ['password', 'change password', 'my account', 'name', 'email'] },
  { label: 'Get Help', hint: 'Page', path: '/help', keywords: ['help', 'videos', 'self support', 'how to', 'guide', 'tutorial'] },
];
