import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import { UiVariantContext } from '../ui/variant';
import { pagedBody, tokenFilter } from '../test/serverGridMock';
import { feeProtectorColumns } from '../lib/gridSpecs/customer';
import { chooseAction, colourOn, openFilters, pickColour, pickValue } from '../test/uiHelpers';
import FeeProtector from './FeeProtector';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const ZERO = '00000000-0000-0000-0000-000000000000';
const tokens = [
  { id: T1, region: 'EU', sellerPartnerId: 'A1', sellerName: 'Shop One', isInError: false },
  { id: T2, region: 'NA', sellerPartnerId: '', sellerName: 'Shop Two', isInError: false },
];
type Row = Record<string, unknown>;
const fee = (id: string, over: Row): Row => ({
  feeProtectorId: id, region: 'EU', personTokenId: T1, base64ImageUrl: 'data:image/png;base64,AA', title: 'Widget', sku: 'S1', fnSKU: 'X1', asin: 'B1', feeType: 'Amazon',
  category: 'Apparel', longest: 10, median: 5, shortest: 2, dimensionUnits: 'inches', weight: 1.5, weightUnits: 'pounds', cost: 3.456, currency: 'EUR', unitsSold: 4, moneyLost: 0,
  highlightColor: 0, ...over,
});
const A1 = 'a1000000-0000-0000-0000-000000000001';
const AC1 = 'c1000000-0000-0000-0000-000000000001';
const A2 = 'a2000000-0000-0000-0000-000000000002';
const A3 = 'a3000000-0000-0000-0000-000000000003';
const rows = (): Row[] => [
  fee(A1, {}),
  fee(AC1, { feeType: 'Actual', longest: 11, median: 6, shortest: 3, weight: 2, cost: 4.5, moneyLost: 1234.5 }),
  fee(A2, { title: 'Gizmo', fnSKU: 'X2', asin: 'B2', region: 'NA', personTokenId: T2, category: 'Other', highlightColor: 1, unitsSold: 0, cost: 1000 }),
  fee(A3, { title: 'Doohickey', fnSKU: 'X3', asin: 'B3', highlightColor: 2, unitsSold: 7, cost: null, longest: null }),
  fee('c3000000-0000-0000-0000-000000000003', { feeType: 'Actual', fnSKU: 'X3', asin: 'B3', moneyLost: -0.4 }),
];

interface Call { url: string; method: string; body: any }
let calls: Call[];
let gridRows: Row[];
function mockFetch() {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    const path = url.replace('/app/api/', '');
    let data: unknown = null;
    if (path === 'Authentication/person/tokens') data = tokens;
    else if (path.startsWith('fee/fees/grid')) {
      // what the server does: Amazon rows only (then the seller filter), Money Lost from the paired Actual row, and the related rows of the shown page
      const pk = (r: Row) => JSON.stringify([r.fnSKU, r.asin]);
      data = pagedBody(path, gridRows as never[], feeProtectorColumns as never, {
        shape: ((rows: Row[]) => rows.map((m) => (m.feeType === 'Amazon' ? { ...m, moneyLost: (rows.find((a) => a.feeType === 'Actual' && a.asin === m.asin && a.fnSKU === m.fnSKU) as Row | undefined)?.moneyLost ?? 0 } : m))) as never,
        prefilter: ((rows: Row[], p: URLSearchParams) => tokenFilter(rows.filter((r) => r.feeType === 'Amazon') as never, p)) as never,
        decorate: ((all: Row[], shown: Row[], base: Row[]) => {
          const hasActual = new Set(all.filter((r) => r.feeType === 'Actual').map(pk));
          const lost = base.filter((r) => hasActual.has(pk(r)) && Number(r.moneyLost) > 0 && Number(r.unitsSold) > 0);
          const byCurrency: Record<string, number> = {};
          for (const r of lost) byCurrency[String(r.currency).toUpperCase()] = (byCurrency[String(r.currency).toUpperCase()] ?? 0) + Number(r.moneyLost);
          return { related: all.filter((r) => shown.some((x) => pk(x) === pk(r))), summary: { products: base.length, withActual: base.filter((r) => hasActual.has(pk(r))).length, overcharged: lost.length, moneyLostByCurrency: byCurrency } };
        }) as never,
      });
    }
    const text = data === null ? '' : JSON.stringify(data);
    return { ok: true, status: text ? 200 : 204, text: async () => text };
  }));
}
function renderPage(session: Record<string, unknown> = { isUserLoggedIn: true, isUserAmazonConnected: true }) {
  return render(
    <MemoryRouter initialEntries={['/fees']}>
      <SessionProvider initial={session}>
        <UiVariantContext.Provider value="modern">
          <Routes>
            <Route path="/fees" element={<FeeProtector />} />
            <Route path="/" element={<div>LOGIN PAGE</div>} />
          </Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
}
const gridTable = () => screen.getAllByRole('table')[0]!;
/** the rows of the main grid only (not the rows of the dimension tables nested in its cells, nor the header / filter rows) */
const dataRows = () => within(gridTable()).getAllByRole('row').filter((r) => r.parentElement?.tagName === 'TBODY' && r.closest('table') === gridTable());
const gridRow = (title: string) => screen.getByText(title).closest('tr[class]') as HTMLElement;
/** the three-dots menu of the row with that title (rows are in grid order: Widget, Gizmo, Doohickey) */
const ROW_INDEX: Record<string, number> = { Widget: 0, Gizmo: 1, Doohickey: 2 };
/** Edit is a button in the row; the three-dots menu holds the colours */
const actOn = async (title: string, name: string) => {
  if (name === 'Edit') await userEvent.click(within(gridRow(title)).getByRole('button', { name: 'Edit' }));
  else await chooseAction(name, ROW_INDEX[title]!);
};

beforeEach(() => { gridRows = rows(); mockFetch(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('FeeProtector gate', () => {
  it('sends a user who is not logged in to the login page and loads no grid', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    await screen.findByText('LOGIN PAGE');
    expect(calls).toHaveLength(0); // not even the tokens
  });
  it('sends a user without an Amazon connection to the login page', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    await screen.findByText('LOGIN PAGE');
  });
});

describe('FeeProtector grid', () => {
  it('loads tokens then the fee grid and lists only the Amazon rows', async () => {
    renderPage();
    await screen.findByText('Gizmo');
    expect(calls.map((c) => c.url.split('?')[0])).toEqual(['/app/api/Authentication/person/tokens', '/app/api/fee/fees/grid']);
    expect(calls[1]!.url).toMatch(/\?page=1&pageSize=10&/); // the server pages: only a page travels
    expect(dataRows()).toHaveLength(3);
    expect(screen.getByText(/Units sold count the last 90 days/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Seller account' }));
    expect(within(screen.getByRole('listbox', { name: 'Seller account' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['ALL', 'Shop One (A1)', 'Shop Two']);
  });

  it('has a column for each fact: item, ASIN, FnSKU, category, region, then Amazon and actual dimensions as sub-columns, units sold, money lost', async () => {
    renderPage();
    await screen.findByText('Widget');
    const table = within(screen.getAllByRole('table')[0]!);
    // two heading rows: the groups, then the sub-columns
    expect(table.getByRole('columnheader', { name: 'Amazon dimensions' })).toHaveAttribute('colspan', '5');
    expect(table.getByRole('columnheader', { name: 'Your actual dimensions' })).toHaveAttribute('colspan', '5');
    for (const h of ['Item', 'ASIN', 'FnSKU', 'Category', 'Region', 'Sold Units', 'Money Lost', 'Action']) expect(table.getByRole('columnheader', { name: h })).toHaveAttribute('rowspan', '2');
    expect(table.getAllByRole('columnheader', { name: 'Longest' })).toHaveLength(2); // one under each group
    expect(table.getAllByRole('columnheader', { name: 'FBA Cost' })).toHaveLength(2);
    const cells = (title: string) => Array.from(gridRow(title).querySelectorAll(':scope > td')).map((c) => c.textContent);
    // Widget: item | ASIN | FnSKU | category | region | Amazon: L M S W cost | actual: L M S W cost | sold | money lost | actions
    const w = cells('Widget');
    expect(w.slice(1, 5)).toEqual(['B1', 'X1', 'Apparel', 'EU']);
    expect(w.slice(5, 10)).toEqual(['10.00in', '5.00in', '2.00in', '1.50lb', '3.46EUR']); // N2 with the unit beside the number
    expect(w.slice(10, 15)).toEqual(['11.00in', '6.00in', '3.00in', '2.00lb', '4.50EUR']);
    expect(w.slice(15, 17)).toEqual(['4', '1,234EUR']); // Math.Round(1234.5) = 1234 (to even), "N0"
    // Gizmo has no Actual row and no units sold: dashes, N/A
    const g = cells('Gizmo');
    expect(g.slice(10, 15)).toEqual(['-', '-', '-', '-', '-']);
    expect(g[16]).toBe('N/A');
    // negative zero prints "-0" like .NET
    expect(within(gridRow('Doohickey')).getByText('-0')).toBeInTheDocument();
  });

  it('shows a summary of the products behind the page (a plain strip, no extra colours)', async () => {
    renderPage();
    await screen.findByText('Widget');
    const strip = screen.getByLabelText('Summary for the selected seller account');
    expect(within(strip).getByText('Products').closest('.ui-fee-tile')).toHaveTextContent('3');
    expect(within(strip).getByText('With actual dimensions').closest('.ui-fee-tile')).toHaveTextContent('2'); // Widget and Doohickey have an Actual row
    expect(within(strip).getByText('Overcharged').closest('.ui-fee-tile')).toHaveTextContent('1'); // only Widget has money lost > 0 and sales
    expect(within(strip).getByText('Money lost').closest('.ui-fee-tile')).toHaveTextContent('1,234EUR');
  });

  it('the ASIN links to the product page of its marketplace and can be copied', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    gridRows[0]!.region = 'GBR'; gridRows[1]!.region = 'GBR'; // Widget's rows: a region with a known marketplace
    renderPage();
    await screen.findByText('Widget');
    const row = gridRow('Widget');
    expect(within(row).getByRole('link', { name: 'B1' })).toHaveAttribute('href', 'https://www.amazon.co.uk/dp/B1');
    expect(within(row).getByRole('link', { name: 'B1' })).toHaveAttribute('target', '_blank');
    expect(within(gridRow('Gizmo')).queryByRole('link', { name: 'B2' })).not.toBeInTheDocument(); // region "NA" is not a marketplace: plain text, no link
    await userEvent.click(within(row).getByRole('button', { name: 'Copy ASIN' }));
    expect(writeText).toHaveBeenCalledWith('B1');
    expect(await within(row).findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('tones rows by highlight colour', async () => {
    renderPage();
    await screen.findByText('Widget');
    expect(gridRow('Widget')).toHaveClass('tone-black');
    expect(gridRow('Gizmo')).toHaveClass('tone-red');
    expect(gridRow('Doohickey')).toHaveClass('tone-yellow');
  });

  it('filters by token, per-column text (title/asin/sku/category, dimensions, units) and colour name', async () => {
    renderPage();
    await screen.findByText('Widget');
    const shown = () => dataRows().map((r) => ['Widget', 'Gizmo', 'Doohickey'].find((t) => within(r).queryByText(t))).join(',');
    const type = async (label: string, text: string) => { const box = screen.getByLabelText(label); await userEvent.clear(box); if (text) await userEvent.type(box, text); };
    await pickValue('Seller account', T2);
    await waitFor(() => expect(shown()).toBe('Gizmo'));
    await pickValue('Seller account', ZERO);
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await openFilters();

    await type('Filter Item', 'b3');
    await waitFor(() => expect(shown()).toBe('Doohickey'));
    await type('Filter Item', 'other');
    await waitFor(() => expect(shown()).toBe('Gizmo'));
    await type('Filter Item', '');

    await type('Filter FBA Cost', 'inch');
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await type('Filter FBA Cost', '1.5');
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await type('Filter FBA Cost', '3.456');
    await waitFor(() => expect(shown()).toBe('Widget'));
    await type('Filter FBA Cost', '');

    await type('Filter Action', 'red');
    await waitFor(() => expect(shown()).toBe('Gizmo'));
  }, 15_000); // a long walk through many filters: slow under a full parallel run

  it('ASIN, FnSKU and Category can each be filtered and sorted on their own', async () => {
    renderPage();
    await screen.findByText('Widget');
    const shown = () => dataRows().map((r) => ['Widget', 'Gizmo', 'Doohickey'].find((t) => within(r).queryByText(t))).join(',');
    await openFilters();
    await userEvent.type(screen.getByLabelText('Filter Category'), 'apparel');
    await waitFor(() => expect(shown()).toBe('Widget,Doohickey')); // Gizmo is "Other"
    await userEvent.clear(screen.getByLabelText('Filter Category'));
    await userEvent.type(screen.getByLabelText('Filter ASIN'), 'b2');
    await waitFor(() => expect(shown()).toBe('Gizmo'));
    await userEvent.clear(screen.getByLabelText('Filter ASIN'));
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await userEvent.click(within(screen.getAllByRole('table')[0]!).getByText('ASIN'));
    await userEvent.click(within(screen.getAllByRole('table')[0]!).getByText('ASIN')); // descending
    await waitFor(() => expect(shown()).toBe('Doohickey,Gizmo,Widget')); // B3, B2, B1
  });

  it('sorts the dimensions column by cost (empty cost counts as 0)', async () => {
    renderPage();
    await screen.findByText('Widget');
    await userEvent.click(within(screen.getAllByRole('table')[0]!).getAllByText('FBA Cost')[0]!); // the Amazon fee column (the one that sorts); the actual one only displays
    const titles = ['Doohickey', 'Widget', 'Gizmo'];
    const order = dataRows().map((r) => titles.find((t) => within(r).queryByText(t)));
    expect(order).toEqual(titles);
  });

  it('changing the colour sends a POST with path parameters', async () => {
    renderPage();
    await screen.findByText('Widget');
    await pickColour(3, 0);
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: `/app/api/fee/highlight/${A1}/3`, method: 'POST' }));
    expect(gridRow('Widget')).toHaveClass('tone-green');
    expect(await colourOn(0)).toBe(3);
  });
});

describe('FeeProtector edit', () => {
  it('edit shows the category select and numeric inputs for the Actual row, save posts both rows and reloads', async () => {
    renderPage();
    await screen.findByText('Widget');
    await actOn('Widget', 'Edit');
    const row = gridRow('Widget');
    expect(within(row).queryByRole('combobox', { name: 'Seller account' })).toBeNull();
    await pickValue('Category', 'Other');
    fireEvent.change(within(row).getByLabelText('Actual longest'), { target: { value: '12.5' } });
    fireEvent.change(within(row).getByLabelText('Actual weight'), { target: { value: '' } });
    expect(within(row).getByLabelText('Actual longest')).toHaveValue(12.5);
    const before = calls.length;
    await userEvent.click(within(row).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(before + 2));
    const post = calls[before]!;
    expect(post).toMatchObject({ url: '/app/api/fee/save/actual/row', method: 'POST' });
    expect(post.body).toHaveLength(2);
    expect(post.body[0]).toMatchObject({ feeProtectorId: A1, feeType: 'Amazon', category: 'Other' });
    expect(post.body[1]).toMatchObject({ feeProtectorId: AC1, feeType: 'Actual', longest: 12.5, median: 6, weight: null });
    expect(calls[before + 1]).toMatchObject({ method: 'GET' });
    expect(calls[before + 1]!.url).toMatch(/^\/app\/api\/fee\/fees\/grid\?page=/); // the current page is asked for again
    // edit mode is over
    await waitFor(() => expect(within(gridRow('Widget')).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument());
    expect(within(gridRow('Widget')).getByRole('button', { name: 'Actions' })).toBeInTheDocument();
  });

  it('the typed values of a row being edited survive another page being fetched (a sort), and Save still posts the whole pair', async () => {
    renderPage();
    await screen.findByText('Widget');
    await actOn('Widget', 'Edit');
    fireEvent.change(within(gridRow('Widget')).getByLabelText('Actual longest'), { target: { value: '12.5' } });
    const n = calls.filter((c) => c.url.includes('fees/grid')).length;
    await userEvent.click(within(gridTable()).getByText('Sold Units')); // the server is asked for the page again, sorted
    await waitFor(() => expect(calls.filter((c) => c.url.includes('fees/grid')).length).toBe(n + 1));
    expect(await screen.findByText('Widget')).toBeInTheDocument();
    expect(within(gridRow('Widget')).getByLabelText('Actual longest')).toHaveValue(12.5);
    const before = calls.length;
    await userEvent.click(within(gridRow('Widget')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    expect(calls[before]!.body).toHaveLength(2);
    expect(calls[before]!.body[1]).toMatchObject({ feeProtectorId: AC1, longest: 12.5 });
  });

  it('edit without an Actual row creates one copied from the Amazon row and saves it', async () => {
    renderPage();
    await screen.findByText('Gizmo');
    await actOn('Gizmo', 'Edit');
    const row = gridRow('Gizmo');
    expect(within(row).getByLabelText('Actual shortest')).toHaveValue(2);
    fireEvent.change(within(row).getByLabelText('Actual shortest'), { target: { value: '9' } });
    const before = calls.length;
    await userEvent.click(within(row).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(before + 2));
    const body = calls[before]!.body;
    expect(body).toHaveLength(2);
    expect(body[1]).toMatchObject({
      feeType: 'Actual', region: null, personTokenId: ZERO, sku: null, fnSKU: 'X2', asin: 'B2', title: 'Gizmo', category: 'Other', longest: 10, shortest: 9, cost: 1000, unitsSold: 0, highlightColor: 0,
    });
    expect(body[1].feeProtectorId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('cancel drops the edits by reloading the grid', async () => {
    renderPage();
    await screen.findByText('Widget');
    await actOn('Widget', 'Edit');
    await pickValue('Category', 'Other');
    const before = calls.length;
    await userEvent.click(within(gridRow('Widget')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(calls.length).toBe(before + 1));
    expect(calls[before]).toMatchObject({ method: 'GET' });
    expect(calls[before]!.url).toMatch(/^\/app\/api\/fee\/fees\/grid\?page=/);
    await waitFor(() => expect(within(gridRow('Widget')).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument());
    expect(within(gridRow('Widget')).getByRole('button', { name: 'Actions' })).toBeInTheDocument();
    expect(within(gridRow('Widget')).getByText('Apparel', { exact: false })).toBeInTheDocument();
  });
});

describe('FeeProtector bulk upload', () => {
  it('switches tabs and offers the template download link', async () => {
    renderPage();
    await screen.findByText('Widget');
    expect(screen.getByRole('tab', { name: 'Fee Protector' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('link', { name: 'Download Template' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Bulk Upload' }));
    expect(screen.getByRole('tab', { name: 'Bulk Upload' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('table')).not.toBeInTheDocument(); // the grid is hidden (not removed) while the other tab is open
    await userEvent.click(screen.getByRole('tab', { name: 'Fee Protector' }));
    expect(await screen.findByText('Widget')).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Bulk Upload' }));
    expect(screen.getByRole('link', { name: 'Download Template' })).toHaveAttribute('href', '/app/api/Fee/download/template');
  });

  it('posts the CSV text and reloads the grid', async () => {
    renderPage();
    await screen.findByText('Widget');
    await userEvent.click(screen.getByRole('tab', { name: 'Bulk Upload' }));
    const before = calls.length;
    const file = new File(['sku,asin\nS1,B1\n'], 'dims.csv', { type: 'text/csv' });
    await userEvent.upload(screen.getByLabelText('Upload CSV file'), file);
    await waitFor(() => expect(calls.length).toBe(before + 2));
    expect(calls[before]).toMatchObject({ url: '/app/api/Fee/upload/template', method: 'POST', body: { csvFile: 'sku,asin\nS1,B1\n' } });
    expect(calls[before + 1]).toMatchObject({ method: 'GET' });
    expect(calls[before + 1]!.url).toMatch(/^\/app\/api\/fee\/fees\/grid\?page=/); // the current page is asked for again
    expect(await screen.findByText('The file was uploaded.')).toBeInTheDocument();
  });

  it('without a chosen file nothing is sent and a message asks for one', async () => {
    renderPage();
    await screen.findByText('Widget');
    await userEvent.click(screen.getByRole('tab', { name: 'Bulk Upload' }));
    const before = calls.length;
    fireEvent.change(screen.getByLabelText('Upload CSV file'), { target: { files: [] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Please choose a .csv file to upload.');
    expect(calls.length).toBe(before);
  });

  it('a refused upload shows the error, the grid is not reloaded and the spinner stops', async () => {
    renderPage();
    await screen.findByText('Widget');
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('upload/template')) { calls.push({ url, method: 'POST', body: undefined }); return { ok: false, status: 400, text: async () => '' }; }
      return base(url, init);
    }));
    await userEvent.click(screen.getByRole('tab', { name: 'Bulk Upload' }));
    const before = calls.length;
    await userEvent.upload(screen.getByLabelText('Upload CSV file'), new File(['bad'], 'dims.csv', { type: 'text/csv' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Uploading dims.csv failed: the server did not accept the data.');
    expect(calls.length).toBe(before + 1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a failed grid load shows a message and the spinner stops', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const ok = url.endsWith('person/tokens');
      return { ok, status: ok ? 200 : 500, text: async () => (ok ? JSON.stringify(tokens) : '') };
    }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the fee grid failed (status 500)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
