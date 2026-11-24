import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import { UiVariantContext } from '../ui/variant';
import { pagedBody, tokenFilter } from '../test/serverGridMock';
import { shipmentsColumns } from '../lib/gridSpecs/customer';
import { chooseAction, colourOn, comboValue, openFilters, pickColour, pickValue } from '../test/uiHelpers';
import Shipments from './Shipments';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const ZERO = '00000000-0000-0000-0000-000000000000';
const tokens = [
  { id: T1, region: 'EU', sellerPartnerId: 'A1', sellerName: 'Shop One', isInError: false },
  { id: T2, region: 'NA', sellerPartnerId: '', sellerName: 'Shop Two', isInError: false },
];
const ship = (n: number, over: Record<string, unknown> = {}) => ({
  allShipmentId: `aaaaaaaa-0000-0000-0000-00000000000${n}`, region: n % 2 ? 'EU' : 'NA', personTokenId: n % 2 ? T1 : T2, shipmentUrlDomain: 'https://sc.example',
  shipmentName: `Ship name ${n}`, from: null, to: null, shipmentId: `FBA${n}`, caseStatus: n === 1 ? 'Open' : 'Closed', shippedQuantity: n * 10, receivedQuantity: n * 5,
  discrepancyQuantity: n * 5, highlightColor: 0, ...over,
});
const grid = () => [ship(1), ship(2, { highlightColor: 1 }), ship(3, { highlightColor: 2 })];
const details = [
  { shipmentItemId: 'd0000000-0000-0000-0000-000000000001', title: 'Widget', imageDataUrl: 'data:image/png;base64,AA', imageWidth: 1, imageHeight: 1, asin: 'B001', fnSKU: 'X001',
    quantityShipped: 10, quantityReceived: 7, discrepancy: 3, adjustedShipped: null, adjustedReceived: null, adjustedDiscrepancy: null },
  { shipmentItemId: 'd0000000-0000-0000-0000-000000000002', title: 'Gadget', imageDataUrl: '', imageWidth: 1, imageHeight: 1, asin: 'B002', fnSKU: 'X002',
    quantityShipped: 4, quantityReceived: 4, discrepancy: 0, adjustedShipped: 5, adjustedReceived: 4, adjustedDiscrepancy: 1 },
  { shipmentItemId: 'd0000000-0000-0000-0000-000000000003', title: 'Doohickey', imageDataUrl: '', imageWidth: 1, imageHeight: 1, asin: 'B003', fnSKU: 'X003',
    quantityShipped: 8, quantityReceived: 1, discrepancy: 7, adjustedShipped: null, adjustedReceived: null, adjustedDiscrepancy: null },
];

interface Call { url: string; method: string; body: unknown }
let calls: Call[];
let uploaded: unknown[];
function mockFetch(overrides: Record<string, (init: RequestInit) => unknown> = {}) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    const path = url.replace('/app/api/', '');
    const handler = Object.entries(overrides).find(([k]) => path.toLowerCase().startsWith(k.toLowerCase()))?.[1];
    let data: unknown = null;
    if (handler) data = handler(init);
    else if (path === 'Authentication/person/tokens') data = tokens;
    else if (path.startsWith('shipment/load/grid')) data = pagedBody(path, grid() as never[], shipmentsColumns as never, { prefilter: tokenFilter as never });
    else if (path.startsWith('shipment/shipment/details/')) data = details;
    else if (path.startsWith('Shipment/view/uploaded/files/')) data = uploaded;
    const text = data === null ? '' : JSON.stringify(data);
    return { ok: true, status: text ? 200 : 204, text: async () => text };
  }));
}

function renderPage(session: Record<string, unknown> = { isUserLoggedIn: true, isUserAmazonConnected: true }) {
  return render(
    <MemoryRouter initialEntries={['/shipments']}>
      <SessionProvider initial={session}>
        <UiVariantContext.Provider value="modern">
          <Routes>
            <Route path="/shipments" element={<Shipments />} />
            <Route path="/" element={<div>LOGIN PAGE</div>} />
          </Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
}
const mainGridRows = () => within(screen.getAllByRole('table')[0]!).getAllByRole('row').filter((r) => r.closest('tbody'));
const dialogOf = (name: string) => within(screen.getByRole('dialog', { name }));
/** the footer "Close" button (the header has a close icon with the same name) */
const closeDialog = async (name: string) => userEvent.click(dialogOf(name).getAllByRole('button', { name: 'Close' }).at(-1)!);
/** opens the "Filters" row of the grid inside the dialog (once) */
const dialogFilters = async (name: string) => { const b = dialogOf(name).getByRole('button', { name: /Filters/ }); if (b.getAttribute('aria-pressed') !== 'true') await userEvent.click(b); };
const postsTo = (suffix: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix));

beforeEach(() => { uploaded = []; mockFetch(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Shipments gate', () => {
  it('sends a user who is not logged in to the login page and loads no grid', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    await screen.findByText('LOGIN PAGE');
    expect(calls).toHaveLength(0); // not even the tokens
  });
  it('sends a user without an Amazon connection to the login page', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    await screen.findByText('LOGIN PAGE');
    expect(calls).toHaveLength(0);
  });
});

describe('Shipments grid', () => {
  it('loads tokens then the grid and shows the rows with the shipment link', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    expect(calls.map((c) => c.url.split('?')[0])).toEqual(['/app/api/Authentication/person/tokens', '/app/api/shipment/load/grid']);
    expect(calls[1]!.url).toMatch(/\?page=1&pageSize=10&/); // the server pages: one page travels, not 4,000 rows
    expect(screen.getByText('All Shipments (CLOSED)')).toBeInTheDocument();
    expect(mainGridRows()).toHaveLength(3);
    const link = screen.getByRole('link', { name: 'FBA1' });
    expect(link).toHaveAttribute('href', 'https://sc.example/fba/inbound-shipment/summary/FBA1/shipmentEvents');
    expect(link).toHaveAttribute('target', '_blank');
    await userEvent.click(screen.getByRole('combobox', { name: 'Seller account' }));
    expect(within(screen.getByRole('listbox', { name: 'Seller account' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['ALL', 'Shop One (A1)', 'Shop Two']);
  });

  it('tones rows by highlight colour', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    const rows = mainGridRows();
    expect(rows[0]).toHaveClass('tone-black');
    expect(rows[1]).toHaveClass('tone-red');
    expect(rows[2]).toHaveClass('tone-yellow');
  });

  it('filters by the selected token', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    await pickValue('Seller account', T2);
    await waitFor(() => expect(mainGridRows()).toHaveLength(1)); // the seller is a parameter of the request: the server filters
    expect(screen.getByText('Ship name 2')).toBeInTheDocument();
    expect(calls.at(-1)!.url).toContain(`token=${T2}`);
    await pickValue('Seller account', ZERO);
    await waitFor(() => expect(mainGridRows()).toHaveLength(3));
    expect(calls.at(-1)!.url).not.toContain('token=');
  });

  it('filters per column with "contains" on the displayed text, including the colour name and numbers', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    await openFilters();
    await userEvent.type(screen.getByLabelText('Filter Case Status'), 'OPE');
    await waitFor(() => expect(mainGridRows()).toHaveLength(1));
    await userEvent.clear(screen.getByLabelText('Filter Case Status'));
    await userEvent.type(screen.getByLabelText('Filter Action'), 'yel');
    expect(await screen.findByText('Ship name 3')).toBeInTheDocument();
    await waitFor(() => expect(mainGridRows()).toHaveLength(1));
    await userEvent.clear(screen.getByLabelText('Filter Action'));
    await userEvent.type(screen.getByLabelText('Filter Shipped Qty'), '20');
    expect(await screen.findByText('Ship name 2')).toBeInTheDocument();
    await waitFor(() => expect(mainGridRows()).toHaveLength(1));
  });

  it('sorts the action column by colour number', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    const header = () => within(screen.getAllByRole('table')[0]!).getByText('Action');
    await userEvent.click(header());
    await userEvent.click(header());
    await waitFor(() => expect(mainGridRows().map((r) => within(r).getAllByRole('cell')[1]!.textContent)).toEqual(['Ship name 3', 'Ship name 2', 'Ship name 1']));
  });

  it('a failed grid load shows a message and the spinner stops', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const ok = url.endsWith('person/tokens');
      return { ok, status: ok ? 200 : 500, text: async () => (ok ? JSON.stringify(tokens) : '') };
    }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the shipments failed (status 500)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a refused colour change shows a message and reloads the grid', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) =>
      (url.includes('/highlight/') ? { ok: false, status: 404, text: async () => '' } : base(url, init))));
    await pickColour(3, 0);
    expect(await screen.findByRole('alert')).toHaveTextContent('Changing the colour failed: the item was not found.');
    await waitFor(() => expect(mainGridRows()[0]).toHaveClass('tone-black'));
    expect(await colourOn(0)).toBe(0);
  });

  it('changing the colour sends a POST with path parameters and restyles the row', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    await pickColour(3, 0);
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/app/api/Shipment/highlight/aaaaaaaa-0000-0000-0000-000000000001/3', method: 'POST' }));
    expect(mainGridRows()[0]).toHaveClass('tone-green');
  });
});

describe('Shipments paging', () => {
  it('a grid sorted by the Action colour is asked for again after an accepted colour change (the row moves, as it always did); an unsorted one is not', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    const loads = () => calls.filter((c) => c.url.includes('shipment/load/grid')).length;
    const n0 = loads();
    await pickColour(2, 0);
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST' }));
    expect(loads()).toBe(n0);
    await userEvent.click(within(screen.getAllByRole('table')[0]!).getByText('Action'));
    await waitFor(() => expect(loads()).toBe(n0 + 1));
    await pickColour(3, 0);
    await waitFor(() => expect(loads()).toBe(n0 + 2));
  });

  it('typing in the search box asks the server once, after a pause, with the text (and the browser language)', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    const n0 = calls.filter((c) => c.url.includes('shipment/load/grid')).length;
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'name 2');
    await waitFor(() => expect(calls.filter((c) => c.url.includes('shipment/load/grid')).length).toBe(n0 + 1));
    const last = new URL(calls.at(-1)!.url, 'http://x');
    expect(last.searchParams.get('search')).toBe('name 2');
    expect(last.searchParams.get('locale')).toBeTruthy();
    expect(await screen.findByText('Ship name 2')).toBeInTheDocument();
    await waitFor(() => expect(mainGridRows()).toHaveLength(1));
  });
});

describe('Shipments adjust dialog', () => {
  const openAdjust = async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    await chooseAction('Adjust', 0);
    await screen.findByText('Widget');
  };
  const modal = () => dialogOf('Adjust shipment');

  it('is hidden until Adjust is pressed, then loads the details of the shipment', async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await chooseAction('Adjust', 0);
    await screen.findByText('Widget');
    expect(calls.at(-1)).toMatchObject({ url: '/app/api/shipment/shipment/details/FBA1', method: 'GET' });
    expect(screen.getByRole('dialog', { name: 'Adjust shipment' })).toBeInTheDocument();
    expect(modal().getByText('Shipment ID: FBA1')).toBeInTheDocument();
    // page size 2: the third item is on the next page
    expect(modal().queryByText('Doohickey')).toBeNull();
    // the adjusted item shows the Adjusted lines (received repeated, discrepancy = adjusted shipped - received)
    expect(modal().getByText('Adjusted:')).toBeInTheDocument();
    const gadgetRow = modal().getByText('Gadget').closest('tr')!;
    expect(within(gadgetRow).getAllByRole('paragraph').map((p) => p.textContent)).toEqual(['Gadget', 'ASIN: B002', 'Fn SKU: X002', '4', 'Adjusted:', '5', '4', ' ', '4', '0', ' ', '1']);
  });

  const tailAfterPosts = () => {
    const i = calls.map((c) => c.method).lastIndexOf('POST');
    return calls.slice(i + 1).map((c) => `${c.method} ${c.url.replace('/app/api/', '').split('?')[0]}`);
  };

  it('Confirm All posts every item with its shipped and received quantities, then refreshes the details and the main grid', async () => {
    await openAdjust();
    await userEvent.click(modal().getByRole('button', { name: 'Confirm All' }));
    await waitFor(() => expect(postsTo('Shipment/item/store/adjustments')).toHaveLength(3));
    expect(postsTo('Shipment/item/store/adjustments').map((c) => c.body)).toEqual(details.map((d) => ({
      personId: ZERO, shipmentItemId: d.shipmentItemId, region: '', shippedQuantity: d.quantityShipped, receivedQuantity: d.quantityReceived,
    })));
    await waitFor(() => expect(tailAfterPosts()).toEqual(['GET shipment/shipment/details/FBA1', 'GET shipment/load/grid']));
  });

  it('Confirm All Shipped posts that item with its own shipped quantity and refreshes both grids', async () => {
    await openAdjust();
    const row = modal().getByText('Widget').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Confirm All Shipped' }));
    await waitFor(() => expect(postsTo('Shipment/item/store/adjustments')).toHaveLength(1));
    expect(postsTo('Shipment/item/store/adjustments')[0]!.body).toEqual({ personId: ZERO, shipmentItemId: details[0]!.shipmentItemId, region: '', shippedQuantity: 10, receivedQuantity: 7 });
    await waitFor(() => expect(tailAfterPosts()).toEqual(['GET shipment/shipment/details/FBA1', 'GET shipment/load/grid']));
  });

  it('Adjust with an empty quantity shows a validation message and posts nothing; a typed quantity is posted and both grids refresh', async () => {
    await openAdjust();
    const row = modal().getByText('Widget').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Adjust' }));
    expect(await modal().findByRole('alert')).toHaveTextContent('Please enter the adjusted shipped quantity.');
    expect(postsTo('Shipment/item/store/adjustments')).toHaveLength(0);

    const input = within(row).getByLabelText('Adjusted shipped quantity');
    await userEvent.type(input, '12');
    expect(within(row).getByText('Adjusted:')).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Adjust' }));
    await waitFor(() => expect(postsTo('Shipment/item/store/adjustments')).toHaveLength(1));
    expect(postsTo('Shipment/item/store/adjustments')[0]!.body).toMatchObject({ shippedQuantity: 12, receivedQuantity: 7 });
    expect(modal().queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(tailAfterPosts()).toEqual(['GET shipment/shipment/details/FBA1', 'GET shipment/load/grid']));
  });

  it('a refused adjustment shows the message in the dialog and the spinner stops', async () => {
    await openAdjust();
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) =>
      (url.includes('store/adjustments') ? { ok: false, status: 404, text: async () => '' } : base(url, init))));
    await userEvent.click(modal().getByRole('button', { name: 'Confirm All' }));
    expect(await modal().findByRole('alert')).toHaveTextContent('Saving the adjustment failed: the item was not found.');
    await waitFor(() => expect(modal().queryByRole('status')).not.toBeInTheDocument());
  });

  it('reopening the dialog resets its grid (filters and page)', async () => {
    await openAdjust();
    await dialogFilters('Adjust shipment');
    fireEvent.change(modal().getByLabelText('Filter Title'), { target: { value: 'x003' } });
    expect(modal().queryByText('Widget')).toBeNull();
    await closeDialog('Adjust shipment');
    await chooseAction('Adjust', 0);
    await waitFor(() => expect(modal().getByText('Widget')).toBeInTheDocument());
    await dialogFilters('Adjust shipment');
    expect(modal().getByLabelText('Filter Title')).toHaveValue('');
  });

  it('the Title filter also matches ASIN and FnSKU', async () => {
    await openAdjust();
    await dialogFilters('Adjust shipment');
    fireEvent.change(modal().getByLabelText('Filter Title'), { target: { value: 'x003' } });
    expect(modal().getByText('Doohickey')).toBeInTheDocument();
    expect(modal().queryByText('Widget')).toBeNull();
  });

  it('the Shipped filter also matches the adjusted quantity', async () => {
    await openAdjust();
    await dialogFilters('Adjust shipment');
    fireEvent.change(modal().getByLabelText('Filter Shipped'), { target: { value: '5' } });
    expect(modal().getByText('Gadget')).toBeInTheDocument();
    expect(modal().queryByText('Widget')).toBeNull();
  });

  it('Close hides the dialog and reloads the main grid', async () => {
    await openAdjust();
    const before = calls.filter((c) => c.url.includes('load/grid')).length;
    await closeDialog('Adjust shipment');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.url.includes('load/grid')).length).toBe(before + 1));
  });
});

describe('Shipments upload dialog', () => {
  const modal = () => dialogOf('Upload shipment document');
  const openUpload = async () => {
    renderPage();
    await screen.findByText('Ship name 1');
    await chooseAction('Upload', 1);
    await screen.findByRole('dialog', { name: 'Upload shipment document' });
  };

  it('opens, lists the uploaded files with download links and closes empty', async () => {
    uploaded = [{ shipmentUploadId: 'f0000000-0000-0000-0000-000000000001', originalFileName: 'inv.pdf', documentType: 'Invoices / Proof of Ownership' }];
    await openUpload();
    expect(calls.at(-1)).toMatchObject({ url: '/app/api/Shipment/view/uploaded/files/aaaaaaaa-0000-0000-0000-000000000002', method: 'GET' });
    expect(modal().getByText('Shipment ID: FBA2')).toBeInTheDocument();
    const link = await modal().findByRole('link', { name: 'inv.pdf(Invoices / Proof of Ownership)' });
    expect(link).toHaveAttribute('href', '/app/api/Shipment/download/file/f0000000-0000-0000-0000-000000000001');
    await closeDialog('Upload shipment document');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('posts each chosen file as base64 JSON with the document type, then refreshes the list', async () => {
    await openUpload();
    await pickValue('Document type', '2');
    uploaded = [{ shipmentUploadId: 'f0000000-0000-0000-0000-000000000009', originalFileName: 'a.png', documentType: 'Proof of Delivery / Bill of Lading' }];
    const a = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
    const b = new File(['hi'], 'b.pdf', { type: 'application/pdf' });
    await userEvent.upload(modal().getByLabelText('Upload shipment document'), [a, b]);
    await waitFor(() => expect(postsTo('Shipment/upload/file')).toHaveLength(2));
    expect(postsTo('Shipment/upload/file').map((c) => c.body)).toEqual([
      { id: ZERO, personId: ZERO, allShipmentId: 'aaaaaaaa-0000-0000-0000-000000000002', region: '', shipmentId: 'FBA2', documentType: 'Proof of Delivery / Bill of Lading', originalFileName: 'a.png', documentData: 'AQID' },
      { id: ZERO, personId: ZERO, allShipmentId: 'aaaaaaaa-0000-0000-0000-000000000002', region: '', shipmentId: 'FBA2', documentType: 'Proof of Delivery / Bill of Lading', originalFileName: 'b.pdf', documentData: 'aGk=' },
    ]);
    await modal().findByRole('link', { name: 'a.png(Proof of Delivery / Bill of Lading)' });
    // POST, GET list, POST, GET list
    const tail = calls.slice(-4).map((c) => `${c.method} ${c.url.replace('/app/api/', '').split('/').slice(0, 2).join('/')}`);
    expect(tail).toEqual(['POST Shipment/upload', 'GET Shipment/view', 'POST Shipment/upload', 'GET Shipment/view']);
  });

  it('a refused upload shows the message in the dialog and the spinner stops', async () => {
    await openUpload();
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) =>
      (url.includes('upload/file') ? { ok: false, status: 400, text: async () => '' } : base(url, init))));
    await userEvent.upload(modal().getByLabelText('Upload shipment document'), new File(['x'], 'a.png', { type: 'image/png' }));
    expect(await modal().findByRole('alert')).toHaveTextContent('Uploading a.png failed: the server did not accept the data.');
    await waitFor(() => expect(modal().queryByRole('status')).not.toBeInTheDocument());
  });

  it('defaults to the first document type each time it is opened', async () => {
    await openUpload();
    await pickValue('Document type', '2');
    expect(comboValue('Document type')).toBe('2');
    await closeDialog('Upload shipment document');
    await chooseAction('Upload', 1);
    await waitFor(() => expect(comboValue('Document type')).toBe('1'));
  });
});
