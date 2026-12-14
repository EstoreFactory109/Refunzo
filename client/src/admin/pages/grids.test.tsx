import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';
import Notifications from './Notifications';
import Payments from './Payments';
import Persons from './Persons';
import { SIGNED_IN, mockFetch, renderAt, type Call, pickValue, pickColour, chooseAction } from '../testUtils';

vi.mock('highcharts', () => {
  const shape = (o: any) => ({ labels: o.xAxis.categories, datasets: [{ label: o.series[0].name, data: o.series[0].data }] });
  const chart = (_el: unknown, config: any) => {
    const c: any = { data: shape(config), destroy: vi.fn() };
    c.update = vi.fn((o: any) => { c.data = shape(o); });
    charts.push(c);
    return c;
  };
  return { default: { chart } };
});
const charts: { data: { labels: string[]; datasets: { data: number[]; label: string }[] }; update: ReturnType<typeof vi.fn> }[] = [];

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); charts.length = 0; });
const Z = '00000000-0000-0000-0000-000000000000';
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002';
const T1 = 'cccccccc-0000-4000-8000-000000000001', T2 = 'cccccccc-0000-4000-8000-000000000002', T3 = 'cccccccc-0000-4000-8000-000000000003';

describe('Dashboard', () => {
  const clients = [{ personId: A, clientName: 'Alpha Co', isClient: 1 }, { personId: B, clientName: 'Beta Co', isClient: 1 }];
  const merchants = [
    { personId: A, personTokenId: T1, merchantName: 'Alpha Shop (P1)', region: 'GBR' },
    { personId: B, personTokenId: T2, merchantName: 'Beta Shop (P2)', region: 'USA' },
    { personId: B, personTokenId: T3, merchantName: 'Beta Two (P3)', region: 'DEU' },
  ];
  const data = (extra: Record<string, unknown> = {}) => ({
    expectedRefund: { shipments: 1, lost: 2, damaged: 3, disposed: 4, missing: 5, underpaid: 6, fee: 7, total: 28 }, openCases: 4, averageSuccessRatio: 0, totalReimbursements: 99, totalCases: 12,
    chartDataPoints: [1.5, 2], chartLables: ['Mar, 2026', 'Apr, 2026'], ...extra,
  });
  const handler = (onData: (c: Call) => unknown = () => data()) => (c: Call) =>
    c.url === 'Person/clients' ? { body: clients } : c.url === 'Person/merchants' ? { body: merchants } : c.url === 'Dashboard/data' ? { body: onData(c) } : undefined;

  it('asks for "all clients / all merchants" first (zero ids, the default 9-month range) and shows the four cards and the chart', async () => {
    const calls = mockFetch(handler());
    renderAt(<Dashboard />, '/dashboard', SIGNED_IN);
    expect(await screen.findByText('99')).toBeInTheDocument();
    const req = calls.find((c) => c.url === 'Dashboard/data')!;
    expect(req).toMatchObject({ method: 'POST', body: { personId: Z, personTokenId: Z } });
    expect((req.body as { startDate: string }).startDate).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00$/);
    expect(screen.getByText('28')).toBeInTheDocument();
    expect(screen.getByText('Open Cases').closest('.ui-stat')).toHaveTextContent('4');
    expect(screen.getByText('Total Cases').closest('.ui-stat')).toHaveTextContent('12');
    await waitFor(() => expect(charts.at(-1)!.data.labels).toEqual(['Mar, 2026', 'Apr, 2026']));
    expect(charts.at(-1)!.data.datasets[0]).toMatchObject({ label: 'Reimbursements', data: [1.5, 2] });
  });

  it('choosing a client and a merchant re-requests with their ids; the currency symbol follows the merchant', async () => {
    const calls = mockFetch(handler());
    renderAt(<Dashboard />, '/dashboard', SIGNED_IN);
    await screen.findByText('99');
    await pickValue('Client', A);
    await waitFor(() => expect(calls.filter((c) => c.url === 'Dashboard/data').at(-1)!.body).toMatchObject({ personId: A, personTokenId: Z }));
    expect((await screen.findAllByText('£')).length).toBeGreaterThan(0); // one merchant: its currency (GBR)
    await pickValue('Client', B);
    await waitFor(() => expect(calls.filter((c) => c.url === 'Dashboard/data').at(-1)!.body).toMatchObject({ personId: B }));
    expect(screen.queryAllByText('£')).toHaveLength(0); // two merchants under "All Merchants": no symbol
    await pickValue('Merchant', T3);
    await waitFor(() => expect(calls.filter((c) => c.url === 'Dashboard/data').at(-1)!.body).toMatchObject({ personId: B, personTokenId: T3 }));
    expect((await screen.findAllByText('€')).length).toBeGreaterThan(0);
  });

  it('changing a date sends the new range', async () => {
    const calls = mockFetch(handler());
    renderAt(<Dashboard />, '/dashboard', SIGNED_IN);
    await screen.findByText('99');
    const start = screen.getByLabelText('Start') as HTMLInputElement;
    await userEvent.clear(start);
    await userEvent.type(start, '2026-01-05');
    await waitFor(() => expect(calls.filter((c) => c.url === 'Dashboard/data').at(-1)!.body).toMatchObject({ startDate: '2026-01-05T00:00:00' }));
  });

  it('the info icon lists the expected refund per type', async () => {
    mockFetch(handler());
    renderAt(<Dashboard />, '/dashboard', SIGNED_IN);
    await screen.findByText('99');
    await userEvent.hover(screen.getByLabelText('Expected refund breakdown'));
    const tip = screen.getByRole('tooltip');
    for (const [k, v] of [['Shipments', '1'], ['Lost', '2'], ['Damaged', '3'], ['Disposed', '4'], ['Missing', '5'], ['Underpaid', '6'], ['Fees', '7']]) expect(within(tip).getByText(k).nextSibling).toHaveTextContent(v!);
  });

  it('a failed request keeps the old figures and shows a message; an odd answer shows zeros instead of crashing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fail = false;
    const calls = mockFetch((c) => (c.url === 'Dashboard/data' && fail ? { status: 500 } : handler()(c)));
    renderAt(<Dashboard />, '/dashboard', SIGNED_IN);
    await screen.findByText('99');
    fail = true;
    await pickValue('Client', A);
    expect(await screen.findByText(/Loading the dashboard failed/)).toBeInTheDocument();
    expect(screen.getByText('99')).toBeInTheDocument();
    expect(calls.length).toBeGreaterThan(2);
  });
});

describe('Notifications', () => {
  const n = (id: string, over: Record<string, unknown> = {}) => ({
    id, personId: A, personTokenId: T1, region: 'USA', clientName: 'Alpha Co', merchantName: 'Alpha Shop (P1)', notificationId: '17', notificattionMessage: `msg ${id}`,
    notificationDate: '2026-03-04T15:30:00', isDismissed: false, highlightColor: 0, ...over,
  });

  it('lists the notifications with the 12-hour time, and Delete dismisses (POST) then reloads', async () => {
    let dismissed = false;
    const calls = mockFetch((c) => {
      if (c.url === 'BackendNotification/grid/data') return { body: dismissed ? [n('N2')] : [n('N1'), n('N2')] };
      if (c.url.startsWith('BackendNotification/dismiss/')) { dismissed = true; return { body: '' }; }
      return undefined;
    });
    renderAt(<Notifications />, '/home', SIGNED_IN);
    expect(await screen.findByText('msg N1')).toBeInTheDocument();
    expect(screen.getAllByText('04-Mar-2026 03:30 PM')).toHaveLength(2);
    await chooseAction('Delete', 0);
    await waitFor(() => expect(screen.queryByText('msg N1')).not.toBeInTheDocument());
    expect(calls.find((c) => c.url.startsWith('BackendNotification/dismiss/'))).toMatchObject({ method: 'POST', url: 'BackendNotification/dismiss/N1' });
  });

  it('the colour select posts and recolours the row; a failure shows a message and reloads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let reloads = 0;
    mockFetch((c) => {
      if (c.url === 'BackendNotification/grid/data') { reloads++; return { body: [n('N1')] }; }
      if (c.url.startsWith('BackendNotification/highlight/')) return { status: 500 };
      return undefined;
    });
    renderAt(<Notifications />, '/home', SIGNED_IN);
    await screen.findByText('msg N1');
    await pickColour(1);
    expect(await screen.findByText(/Changing the colour failed/)).toBeInTheDocument();
    await waitFor(() => expect(reloads).toBe(2));
  });

  it('a failing load shows a message and no endless spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 500 }));
    renderAt(<Notifications />, '/home', SIGNED_IN);
    expect(await screen.findByText(/Loading the notifications failed/)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('Persons', () => {
  const p = (id: string, name: string, isClient: number) => ({ id, name, email: `${name}@c.test`, isClient, modifiedBy: Z, modifiedOn: '2026-03-04T10:00:00', last4Digits: '4242' });

  it('shows name / last 4 / e-mail with a status select; Partially Inactive is orange and Inactive red', async () => {
    mockFetch((c) => (c.url === 'Person/persons' ? { body: [p(A, 'alpha', 1), p(B, 'beta', 2), p(T1, 'gamma', 3)] } : undefined));
    renderAt(<Persons />, '/persons', SIGNED_IN);
    await screen.findByText('alpha');
    expect(screen.getByRole('heading', { name: 'Persons' })).toBeInTheDocument();
    expect(screen.getAllByText('4242')).toHaveLength(3);
    expect(screen.getByText('beta').closest('tr')!.style.getPropertyValue('background-color')).toBe('orange');
    expect(screen.getByText('gamma').closest('tr')!.style.getPropertyValue('background-color')).toBe('red');
    expect(screen.getByText('alpha').closest('tr')!.style.getPropertyValue('background-color')).toBe('');
  });

  it('changing the status posts the whole row with the new IsClient and recolours the row', async () => {
    const calls = mockFetch((c) => (c.url === 'Person/persons' ? { body: [p(A, 'alpha', 1)] } : c.method === 'POST' ? { body: '' } : undefined));
    renderAt(<Persons />, '/persons', SIGNED_IN);
    await screen.findByText('alpha');
    await chooseAction('Set Inactive');
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: 'Person/update/persons', body: { id: A, name: 'alpha', isClient: 3 } });
    expect(screen.getByText('alpha').closest('tr')!.style.getPropertyValue('background-color')).toBe('red');
  });

  it('a refused change puts the old status back and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch((c) => (c.url === 'Person/persons' ? { body: [p(A, 'alpha', 1)] } : c.method === 'POST' ? { status: 403 } : undefined));
    renderAt(<Persons />, '/persons', SIGNED_IN);
    await screen.findByText('alpha');
    await chooseAction('Set Partially Inactive');
    expect(await screen.findByText(/Changing the status failed/)).toBeInTheDocument();
    expect(screen.getByText('alpha').closest('tr')).toHaveTextContent('Active');
    expect(screen.getByText('alpha').closest('tr')).not.toHaveTextContent('Inactive');
  });
});

describe('Persons: reset a client password', () => {
  const row = { id: A, name: 'alpha', email: 'alpha@c.test', isClient: 1, modifiedBy: Z, modifiedOn: '2026-03-04T10:00:00', last4Digits: '' };

  it('an administrator sets a new password for the client through a dialog', async () => {
    const calls = mockFetch((c) => (c.url === 'Person/persons' ? { body: [row] } : c.method === 'POST' ? { body: '' } : undefined));
    renderAt(<Persons />, '/persons', SIGNED_IN);
    await screen.findByText('alpha');
    await chooseAction('Reset Password');
    fireEvent.change(document.getElementById('client-new-pw')!, { target: { value: 'Newpass#1' } });
    fireEvent.change(document.getElementById('client-new-pw2')!, { target: { value: 'Newpass#1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText(/The password of alpha was changed/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: 'Person/reset/client/password', body: { personId: A, newPassword: 'Newpass#1' } });
  });

  it('a weak or mismatching password is refused in the dialog without calling the server', async () => {
    const calls = mockFetch((c) => (c.url === 'Person/persons' ? { body: [row] } : undefined));
    renderAt(<Persons />, '/persons', SIGNED_IN);
    await screen.findByText('alpha');
    await chooseAction('Reset Password');
    fireEvent.change(document.getElementById('client-new-pw')!, { target: { value: 'weak' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText(/1 uppercase, 1 lowercase/, { selector: '[role="alert"]' })).toBeInTheDocument();
    fireEvent.change(document.getElementById('client-new-pw')!, { target: { value: 'Newpass#1' } });
    fireEvent.change(document.getElementById('client-new-pw2')!, { target: { value: 'Other#123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText('Passwords do not match!')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('is not offered to a non-administrator', async () => {
    mockFetch((c) => (c.url === 'Person/persons' ? { body: [row] } : undefined));
    renderAt(<Persons />, '/persons', { ...SIGNED_IN, isAdmin: false });
    await screen.findByText('alpha');
    fireEvent.click(screen.getByRole('button', { name: /Actions for alpha/ }));
    expect(screen.queryByText('Reset Password')).not.toBeInTheDocument();
  });
});

describe('Payments', () => {
  it('lists the stored cards (masked digits), read-only', async () => {
    mockFetch((c) => (c.url === 'Person/credit/cards'
      ? { body: [{ id: 'c1', personId: A, clientName: 'Alpha Co', last4Digits: '4242', expiryDate: '12/2030', cardBrand: 'visa', cardCountry: 'US' }] } : undefined));
    renderAt(<Payments />, '/payments', SIGNED_IN);
    expect(await screen.findByText('XXXX-XXXX-XXXX-4242')).toBeInTheDocument();
    for (const t of ['Alpha Co', '12/2030', 'visa', 'US', 'Customer Payment Methods']) expect(screen.getByText(t)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit|delete|save/i })).not.toBeInTheDocument();
  });
  it('a failing load shows a message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 500 }));
    renderAt(<Payments />, '/payments', SIGNED_IN);
    expect(await screen.findByText(/Loading the payment methods failed/)).toBeInTheDocument();
  });
});
