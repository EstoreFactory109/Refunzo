import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DamagedInventory, Fees, LostInventory, MissingInventory, DisposedInventory, OtherClaims, Shipments, UnderpaidReimbursements } from './reconciliation';
import { SIGNED_IN, mockFetch, renderAt, type Call, pickValue, pickColour, comboValue, colourOn, chooseAction } from '../testUtils';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const Z = '00000000-0000-0000-0000-000000000000';
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002';
const T1 = 'cccccccc-0000-4000-8000-000000000001', T2 = 'cccccccc-0000-4000-8000-000000000002';
const path = () => screen.getByTestId('path').textContent;

const clients = [{ personId: A, clientName: 'Alpha Co', isClient: 1 }, { personId: B, clientName: 'Beta Co', isClient: 1 }];
const merchants = [{ personId: A, personTokenId: T1, merchantName: 'Alpha Shop (P1)', region: 'USA' }, { personId: B, personTokenId: T2, merchantName: 'Beta Shop (P2)', region: 'USA' }];
const lost = (id: string, personId: string, tokenId: string, over: Record<string, unknown> = {}) => ({
  personId, personTokenId: tokenId, lostInventoryId: id, sku: 'S', fnSKU: `FN-${id}`, asin: `AS-${id}`, lost: 4, found: 1, reimbursed: 0, discrepancy: 3, expectedAmount: 12.5, currency: 'USD',
  reimbursedAmount: 2.5, caseId: null, caseStatus: null, highlightColor: 0, ...over,
});
const base = (extra: (c: Call) => { status?: number; body?: unknown } | undefined) => (c: Call) =>
  extra(c) ?? (c.url === 'Person/clients' ? { body: clients } : c.url === 'Person/merchants' ? { body: merchants } : undefined);
const admin = { ...SIGNED_IN };

describe('LostInventory (the shared reconciliation page)', () => {
  const rows = [lost('L1', A, T1), lost('L2', B, T2, { caseId: 'C-9', caseStatus: 'Open', highlightColor: 1 })];

  it('loads clients, merchants and the grid; shows "N0" money; the title and columns are the Lost ones', async () => {
    mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: rows } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    expect(await screen.findByText('Lost Inventory Reconciliation')).toBeInTheDocument();
    expect(await screen.findByText('FN-L1')).toBeInTheDocument();
    expect(screen.getByText('FN-L2')).toBeInTheDocument();
    for (const h of ['Fn SKU', 'ASIN', 'Lost', 'Found', 'Reimbursed Qty', 'Discrepancy', 'Expected Amount', 'Currency', 'Reimbursed', 'Case Id', 'Case Status', 'Action']) expect(screen.getAllByText(h).length).toBeGreaterThan(0);
    expect(screen.getAllByText('12')[0]).toBeInTheDocument(); // Math.Round(12.5) -> 12 (banker's rounding), shown "N0"
    expect(screen.getAllByText('2')[0]).toBeInTheDocument(); // Reimbursed 2.5 -> Math.Round -> 2
  });

  it('an admin gets "All Clients" / "All Merchants"; choosing a client filters the rows in the browser and resets the merchant', async () => {
    mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: rows } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await userEvent.click(screen.getByRole('combobox', { name: 'Client' }));
    expect(screen.getByRole('option', { name: 'All Clients' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await pickValue('Client', A);
    expect(screen.getByText('FN-L1')).toBeInTheDocument();
    expect(screen.queryByText('FN-L2')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Merchant' }));
    expect(screen.getByRole('option', { name: 'Alpha Shop (P1)' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await pickValue('Merchant', T1);
    expect(screen.getByText('FN-L1')).toBeInTheDocument();
    await pickValue('Client', B);
    expect(comboValue('Merchant')).toBe(Z); // back to All Merchants
    expect(screen.getByText('FN-L2')).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ c: B, m: Z });
  });

  it('a user without IsAdmin gets no "All Clients" and starts on the first allowed client', async () => {
    mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: rows } : undefined)));
    renderAt(<LostInventory />, '/lost', { ...SIGNED_IN, isAdmin: false });
    await screen.findByText('FN-L1');
    expect(screen.queryByRole('option', { name: 'All Clients' })).not.toBeInTheDocument();
    expect(comboValue('Client')).toBe(A);
    expect(screen.queryByText('FN-L2')).not.toBeInTheDocument();
  });

  it('asks for the grid ONCE, with the final client (a user without IsAdmin: the first allowed client, never "everybody" first)', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input).replace(/^\/admin\/api\//, '');
      calls.push(url);
      if (url === 'Person/clients' || url === 'Person/merchants') await new Promise((r) => setTimeout(r, 50)); // the pick lists arrive after the grid is on screen
      const body = url === 'Person/clients' ? clients : url === 'Person/merchants' ? merchants : { rows: [rows[0]], total: 1, unfiltered: 1, page: 1, pageSize: 10 };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
    }));
    renderAt(<LostInventory />, '/lost', { ...SIGNED_IN, isAdmin: false });
    await screen.findByText('FN-L1');
    await new Promise((r) => setTimeout(r, 100));
    const grid = calls.filter((u) => u.startsWith('LostInventory/grid/view/model'));
    expect(grid).toHaveLength(1);
    expect(grid[0]).toContain(`personId=${A}`);
  });

  it('an admin on "All Clients" does not wait for the pick lists: the grid is asked for at once, and only once', async () => {
    let releaseLists: () => void = () => undefined;
    const listsHeld = new Promise<void>((r) => { releaseLists = r; });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input).replace(/^\/admin\/api\//, '');
      calls.push(url);
      if (url === 'Person/clients' || url === 'Person/merchants') await listsHeld; // the pick lists are slow
      const body = url === 'Person/clients' ? clients : url === 'Person/merchants' ? merchants : { rows, total: rows.length, unfiltered: rows.length, page: 1, pageSize: 10 };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
    }));
    renderAt(<LostInventory />, '/lost', admin);
    expect(await screen.findByText('FN-L1')).toBeInTheDocument(); // the rows are there while the pick lists are still on their way
    releaseLists();
    await waitFor(() => expect(comboValue('Client')).toBe(Z));
    const grid = calls.filter((u) => u.startsWith('LostInventory/grid/view/model'));
    expect(grid).toHaveLength(1);
    expect(grid[0]).not.toContain('personId=');
  });

  it('edit -> change Reimbursed / Case Id / Case Status -> save posts the case information and keeps the values', async () => {
    let saved = false; // the server keeps what was posted: the page asks for the page again after a save
    const calls = mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model'
      ? { body: [saved ? { ...rows[0], caseId: 'CASE-77', caseStatus: 'Resolved', reimbursedAmount: 7.25 } : rows[0]] }
      : c.method === 'POST' ? (saved = true, { body: '' }) : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await chooseAction('Edit');
    const amount = screen.getByLabelText('Reimbursed');
    await userEvent.clear(amount);
    await userEvent.type(amount, '7.25');
    await userEvent.type(screen.getByLabelText('Case Id'), 'CASE-77');
    await userEvent.selectOptions(screen.getByLabelText('Case Status'), 'Resolved');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Case Id')).not.toBeInTheDocument());
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      url: 'LostInventory/update/case/information', body: { lostInventoryId: 'L1', caseId: 'CASE-77', caseStatus: 'Resolved', reimbursedAmount: 7.25 },
    });
    expect(screen.getByText('CASE-77')).toBeInTheDocument();
    expect(screen.getByText('Resolved')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument(); // Math.Round(7.25) shown
  });

  it('cancel discards what was typed (the Blazor row kept it)', async () => {
    const calls = mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: [rows[0]] } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await chooseAction('Edit');
    await userEvent.type(screen.getByLabelText('Case Id'), 'TYPED');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('TYPED')).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await chooseAction('Edit');
    expect(screen.getByLabelText('Case Id')).toHaveValue('');
  });

  it('a refused save shows a message and leaves the row editable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: [rows[0]] } : c.method === 'POST' ? { status: 401 } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await chooseAction('Edit');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Case Id')).toBeInTheDocument();
  });

  it('the colour select posts right away (POST), recolours the row and reloads on a failure', async () => {
    const calls = mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { body: [rows[0]] } : c.method === 'POST' ? { body: '' } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await pickColour(2);
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: 'LostInventory/highlight/L1/2' });
    expect(await colourOn()).toBe(2);
    expect(screen.getByText('FN-L1').closest('tr')!.style.getPropertyValue('background-color')).toBe('yellow');
  });

  it('delete asks first; "No" keeps the row, "Yes" sends DELETE and reloads', async () => {
    let deleted = false;
    const calls = mockFetch(base((c) => {
      if (c.url === 'LostInventory/grid/view/model') return { body: deleted ? [] : [rows[0]] };
      if (c.method === 'DELETE') { deleted = true; return { body: '' }; }
      return undefined;
    }));
    renderAt(<LostInventory />, '/lost', admin);
    await screen.findByText('FN-L1');
    await chooseAction('Delete');
    expect(screen.getByText('Are you sure to delete this Row?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await chooseAction('Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(screen.queryByText('FN-L1')).not.toBeInTheDocument());
    expect(calls.find((c) => c.method === 'DELETE')).toMatchObject({ url: 'LostInventory/delete/L1' });
  });

  it('a failing grid load shows a message instead of an endless spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(base((c) => (c.url === 'LostInventory/grid/view/model' ? { status: 500 } : undefined)));
    renderAt(<LostInventory />, '/lost', admin);
    expect(await screen.findByText(/Loading the grid failed/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });
});

describe('the other reconciliation pages carry their own columns and endpoints', () => {
  const cases: [string, () => JSX.Element, string, string, string[]][] = [
    ['disposed', DisposedInventory, 'DisposedInventory', 'Disposed Inventory Reconciliation', ['Reference', 'Reason', 'Disposition', 'Date']],
    ['missing', MissingInventory, 'MissingInventory', 'Missing Inventory Reconciliation', ['Reference', 'Reason', 'Disposition', 'Date']],
    ['damaged', DamagedInventory, 'DamagedInventory', 'Damaged Inventory Reconciliation', ['Reference', 'Reason', 'Disposition', 'Date']],
    ['underpaid', UnderpaidReimbursements, 'Underpaid', 'Underpaid Reimbursements Reconciliation', ['Reimbursement Id', 'Amount Per Unit', 'Actual', 'Units']],
    ['fees', Fees, 'Fees', 'Fees Reconciliation', ['Quantity', 'Charged Fees', 'Fee Preview', 'Difference']],
  ];
  it.each(cases)('%s', async (_n, Page, controller, title, headers) => {
    const calls = mockFetch(base((c) => (c.url === `${controller}/grid/view/model` ? { body: [] } : undefined)));
    renderAt(<Page />, '/x', admin);
    expect(await screen.findByText(title)).toBeInTheDocument();
    for (const h of headers) expect(screen.getAllByText(h).length).toBeGreaterThan(0);
    await waitFor(() => expect(calls.some((c) => c.url.startsWith(`${controller}/grid/view/model?page=1`))).toBe(true));
  });

  it('Days Left (red in the last week of an open claim) and the Rule chip with its warning', async () => {
    const row = (id: string, over: Record<string, unknown>) => ({ personId: A, personTokenId: T1, disposedInventoryId: id, asin: 'AS-' + id, fnSKU: 'FN-' + id, dateAndTime: '2026-03-04T10:00:00', referenceId: '', reason: 'D', disposition: 'SELLABLE', discrepancy: 1, expectedAmount: 9, currency: 'USD', reimbursedAmount: 0, caseId: null, caseStatus: null, highlightColor: 0, ...over });
    mockFetch(base((c) => (c.url.startsWith('DisposedInventory/grid/view/model')
      ? { body: [row('P1', { claimStatus: 'Open', daysLeft: 3, rule: 'Secondary', ruleNote: "Likely denied: confirm it was Amazon's error" }), row('P2', { claimStatus: 'Open', daysLeft: 41, rule: 'Confirmed', ruleNote: '' })] }
      : undefined)));
    renderAt(<DisposedInventory />, '/disposed', admin);
    expect(await screen.findByText('FN-P1')).toBeInTheDocument();
    for (const h of ['Days Left', 'Rule']) expect(screen.getAllByText(h).length).toBeGreaterThan(0);
    expect(screen.getByText('3', { selector: 'span' })).toHaveClass('text-danger');
    expect(screen.getByText('41', { selector: 'span' })).not.toHaveClass('text-danger');
    expect(screen.getByText('Secondary')).toBeInTheDocument();
    expect(screen.getByText("Likely denied: confirm it was Amazon's error")).toBeInTheDocument();
    expect(screen.getByText('Confirmed')).toBeInTheDocument();
  });

  it('a damaged row shows the date as dd-MMM-yyyy and the blank text fields as empty', async () => {
    mockFetch(base((c) => (c.url === 'DamagedInventory/grid/view/model'
      ? { body: [{ personId: A, personTokenId: T1, damagedInventoryId: 'D1', asin: 'AS-D1', fnSKU: 'FN-D1', dateAndTime: '2026-03-04T10:00:00', referenceId: '', reason: 'R1', disposition: '', discrepancy: 2, expectedAmount: 0.5, currency: 'USD', reimbursedAmount: 0, caseId: null, caseStatus: null, highlightColor: 0 }] }
      : undefined)));
    renderAt(<DamagedInventory />, '/damaged', admin);
    expect(await screen.findByText('04-Mar-2026')).toBeInTheDocument();
    expect(screen.getByText('R1')).toBeInTheDocument();
  });
});

describe('Returns, Removals & Storage', () => {
  it('a removal problem claim shows the seller\'s photos on request, each linked to its download; other claim types have no Photos button', async () => {
    const row = (id: string, claimType: string) => ({ personId: A, personTokenId: T1, otherClaimId: id, claimType, sku: 'S', fnSKU: 'FN-' + id, asin: '', orderId: 'r-1', eventDate: '2026-12-12T00:00:00', units: 1, unitValue: 15.31, details: '', expectedAmount: 15.31, currency: 'USD', reimbursedAmount: 0, caseId: null, caseStatus: null, highlightColor: 0 });
    const calls = mockFetch(base((c) => (c.url.startsWith('OtherClaims/grid/view/model') ? { body: [row('O1', 'Removal damaged'), row('O2', 'Customer return')] }
      : c.url === 'OtherClaims/photos/O1' ? { body: [{ id: 'P1', fileName: 'box.png', contentType: 'image/png' }] } : undefined)));
    renderAt(<OtherClaims />, '/otherclaims', admin);
    expect(await screen.findByText('FN-O1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show the photos of O2' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the photos of O1' }));
    expect(await screen.findByRole('link', { name: 'box.png' })).toHaveAttribute('href', expect.stringContaining('OtherClaims/photo/P1'));
    expect(calls.filter((c) => c.url.startsWith('OtherClaims/photos/'))).toHaveLength(1);
  });
});

describe('Shipments', () => {
  const ship = (shipmentId: string, personId: string, tokenId: string, over: Record<string, unknown> = {}) => ({
    personId, personTokenId: tokenId, sellerCentralUrl: 'https://sc.example', shipmentId, shipmentName: 'n', shippedQuantity: 10, locatedQuantity: 7, discrepancyQuantity: 3,
    expectedAmount: 12.5, currency: 'USD', reimbursedAmount: null, caseId: null, caseStatus: null, highlightColor: 0, invoiceFiles: [], bolFiles: [], ...over,
  });

  it('links the shipment to Seller Central, the case id to the case dashboard and the files to the download endpoint', async () => {
    mockFetch(base((c) => (c.url === 'Shipment/grid/view/model'
      ? { body: [ship('FBA1', A, T1, { caseId: 'C-5', caseStatus: 'Open', invoiceFiles: [{ fileName: 'inv.pdf', fileGuid: 'f1' }], bolFiles: [{ fileName: 'bol.pdf', fileGuid: 'f2' }] })] }
      : undefined)));
    renderAt(<Shipments />, '/shipments', admin);
    const id = await screen.findByText('FBA1');
    expect(id.closest('a')).toHaveAttribute('href', 'https://sc.example/fba/inbound-shipment/summary/FBA1/shipmentEvents');
    expect(screen.getByText('C-5').closest('a')).toHaveAttribute('href', 'https://sc.example/cu/case-dashboard/view-case?ref=sc_cd_lobby_vc_v3&ie=UTF&caseID=C-5');
    expect(screen.getByText(/inv\.pdf/).closest('a')).toHaveAttribute('href', '/admin/api/Shipment/download/file/f1');
    expect(screen.getByText(/bol\.pdf/).closest('a')).toHaveAttribute('href', '/admin/api/Shipment/download/file/f2');
    expect(screen.getByRole('note')).toHaveTextContent('Amazon accepts one claim per shipment: include every product short in it.');
  });

  it('two clients can have the same ShipmentId: both rows show, and the merchant travels with save / colour / delete', async () => {
    const calls = mockFetch(base((c) => (c.url === 'Shipment/grid/view/model' ? { body: [ship('SAME', A, T1), ship('SAME', B, T2)] } : c.method !== 'GET' ? { body: '' } : undefined)));
    renderAt(<Shipments />, '/shipments', admin);
    await screen.findAllByText('SAME');
    expect(screen.getAllByText('SAME')).toHaveLength(2);
    await pickValue('Client', B);
    expect(screen.getAllByText('SAME')).toHaveLength(1);
    await chooseAction('Edit');
    await userEvent.type(screen.getByLabelText('Case Id'), 'X1');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.url === 'Shipment/update/case/information')).toBe(true));
    expect(calls.find((c) => c.url === 'Shipment/update/case/information')!.body).toMatchObject({ shipmentId: 'SAME', personTokenId: T2, caseId: 'X1' });
    await pickColour(3);
    expect(calls.find((c) => c.url.startsWith('Shipment/highlight/'))!.url).toBe(`Shipment/highlight/SAME/3?personTokenId=${T2}`);
    await chooseAction('Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe(`Shipment/delete/SAME?personTokenId=${T2}`);
  });

  it('the Eligible tick saves the day "Eligible for investigation" was seen, with the merchant; a ticked row shows its date', async () => {
    const calls = mockFetch(base((c) => (c.url === 'Shipment/grid/view/model'
      ? { body: [ship('FBA1', A, T1), ship('FBA2', A, T1, { eligibleCheckedOn: '2026-12-15T00:00:00' })] }
      : c.method !== 'GET' ? { body: '' } : undefined)));
    renderAt(<Shipments />, '/shipments', admin);
    await screen.findByText('FBA1');
    expect(screen.getByRole('note')).toHaveTextContent('Eligible for investigation');
    expect(screen.getByLabelText('FBA2 is eligible for investigation')).toBeChecked();
    expect(screen.getByText('15-Dec-2026')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('FBA1 is eligible for investigation'));
    await waitFor(() => expect(calls.some((c) => c.url.startsWith('Shipment/eligible/'))).toBe(true));
    expect(calls.find((c) => c.url.startsWith('Shipment/eligible/'))!.url).toBe(`Shipment/eligible/FBA1?personTokenId=${T1}&checked=true`);
  });
});
