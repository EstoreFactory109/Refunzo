import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DataGrid, pageWindow, type Column } from './DataGrid';
import { UiVariantContext } from '../ui/variant';

interface Row { id: string; name: string; city: string; qty: number; color: number }
const rows: Row[] = [
  { id: '1', name: 'Alpha', city: 'Paris', qty: 5, color: 1 },
  { id: '2', name: 'Beta', city: 'Berlin', qty: 12, color: 0 },
  { id: '3', name: 'Gamma', city: 'Paris', qty: 7, color: 2 },
  { id: '4', name: 'Delta', city: 'Rome', qty: 1, color: 3 },
];
const cols: Column<Row>[] = [
  { key: 'name', caption: 'Name' }, { key: 'city', caption: 'City' }, { key: 'qty', caption: 'Qty' },
  { key: 'color', caption: 'Action', value: (r) => r.color, stickyRight: true },
];
const COLORS: Record<number, Record<string, string>> = { 0: { 'background-color': 'black' }, 1: { 'background-color': 'red' }, 2: { 'background-color': 'yellow' }, 3: { 'background-color': 'green' } };

const modern = (data: Row[] = rows, props: Partial<React.ComponentProps<typeof DataGrid<Row>>> = {}) =>
  render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={data} rowKey={(r) => r.id} {...props} /></UiVariantContext.Provider>);
const bodyRows = () => within(document.querySelector('tbody')!).getAllByRole('row');

describe('DataGrid (modern look)', () => {
  it('has the toolbar: search box, Filters button and the record count; the filter row is hidden at first', () => {
    modern();
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('4 records')).toBeInTheDocument();
    expect(screen.queryByLabelText('Filter Name')).not.toBeInTheDocument();
    expect(bodyRows()).toHaveLength(4);
  });

  it('the search box matches ANY column (case-insensitive) but not the Action column', async () => {
    modern();
    await userEvent.type(screen.getByRole('searchbox'), 'PARIS');
    expect(bodyRows().map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Alpha'), expect.stringContaining('Gamma')]));
    expect(bodyRows()).toHaveLength(2);
    expect(screen.getByText('2 records')).toBeInTheDocument();
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.type(screen.getByRole('searchbox'), '3'); // the Action column holds 3 for Delta: not searchable
    expect(screen.getByText('No records to display')).toBeInTheDocument();
    expect(screen.getByText(/Nothing matches the search or filters/)).toBeInTheDocument();
  });

  it('the Filters button reveals the per-column filters, counts the active ones, and Clear resets everything', async () => {
    modern();
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.type(screen.getByLabelText('Filter City'), 'par');
    expect(bodyRows()).toHaveLength(2);
    expect(screen.getByLabelText('1 active filters')).toHaveTextContent('1');
    await userEvent.type(screen.getByLabelText('Filter Name'), 'gam');
    expect(bodyRows()).toHaveLength(1);
    expect(screen.getByLabelText('2 active filters')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(bodyRows()).toHaveLength(4);
    expect(screen.queryByLabelText(/active filters/)).not.toBeInTheDocument();
  });

  it('a header click sorts ascending, then descending, then off; the header says so', async () => {
    modern();
    const names = () => bodyRows().map((r) => within(r).getAllByRole('cell')[0]!.textContent);
    await userEvent.click(screen.getByText('Qty'));
    expect(names()).toEqual(['Delta', 'Alpha', 'Gamma', 'Beta']);
    expect(screen.getByText('Qty').closest('th')).toHaveAttribute('aria-sort', 'ascending');
    await userEvent.click(screen.getByText('Qty'));
    expect(names()).toEqual(['Beta', 'Gamma', 'Alpha', 'Delta']);
    expect(screen.getByText('Qty').closest('th')).toHaveAttribute('aria-sort', 'descending');
    await userEvent.click(screen.getByText('Qty'));
    expect(names()).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
  });

  it('the row highlight becomes a tone class (tint + edge) instead of the loud inline colours; the sticky column is marked', () => {
    modern(rows, { rowImportantStyle: (r) => COLORS[r.color] });
    const trs = bodyRows();
    expect(trs[0]).toHaveClass('tone-red');
    expect(trs[1]).toHaveClass('tone-black');
    expect(trs[2]).toHaveClass('tone-yellow');
    expect(trs[3]).toHaveClass('tone-green');
    expect(trs[0]!.getAttribute('style') ?? '').not.toMatch(/background-color/);
    expect(within(trs[0]!).getAllByRole('cell')[3]).toHaveClass('is-sticky-r');
    expect(screen.getByText('Action').closest('th')).toHaveClass('is-sticky-r');
  });

  it('starts at 10 rows per page (the classic grid at 5), pages with a numbered pager and changes the page size', async () => {
    const many: Row[] = Array.from({ length: 35 }, (_, i) => ({ id: String(i), name: `N${i}`, city: 'C', qty: i, color: 0 }));
    modern(many);
    expect(bodyRows()).toHaveLength(10);
    expect(screen.getByText('Showing Rows 1 to 10 of 35')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Showing Rows 11 to 20 of 35')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: 'Last page' }));
    expect(screen.getByText('Showing Rows 31 to 35 of 35')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Page size'), '25');
    expect(bodyRows()).toHaveLength(25);
    expect(screen.getByText('Showing Rows 1 to 25 of 35')).toBeInTheDocument();
  });

  it('rowTone gives the row its tone (and wins over rowImportantStyle)', () => {
    modern(rows, { rowTone: (r) => (r.color === 1 ? 'green' : undefined), rowImportantStyle: (r) => COLORS[r.color] });
    const trs = bodyRows();
    expect(trs[0]).toHaveClass('tone-green');
    expect(trs[0]).not.toHaveClass('tone-red');
    expect(trs[2]).toHaveClass('tone-yellow'); // no rowTone for this row: the important style decides
  });

  it('a grid that offers no 10-row page size keeps its own default (the modern 10 only applies when 10 is offered)', () => {
    const many: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: `N${i}`, city: 'C', qty: i, color: 0 }));
    modern(many, { pageSizes: [2], defaultPageSize: 2, showPageSizes: false });
    expect(bodyRows()).toHaveLength(2);
    expect(screen.getByText('Showing Rows 1 to 2 of 5')).toBeInTheDocument();
  });

  it('an empty grid shows the empty state; the classic look (no provider) has no search box', () => {
    modern([], { emptyText: 'Nothing yet' });
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
  });
  it('without the modern provider the classic grid is unchanged', () => {
    render(<DataGrid columns={cols} data={rows} rowKey={(r) => r.id} />);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Filter Name')).toBeInTheDocument();
    expect(document.querySelectorAll('tbody tr')).toHaveLength(4);
  });
});

describe('pageWindow', () => {
  it('1 … 4 [5] 6 … 20', () => {
    expect(pageWindow(5, 20)).toEqual([1, null, 4, 5, 6, null, 20]);
    expect(pageWindow(1, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(1, 20)).toEqual([1, 2, null, 20]);
    expect(pageWindow(20, 20)).toEqual([1, null, 19, 20]);
    expect(pageWindow(1, 1)).toEqual([1]);
  });

  it('grouped headings: a group sits over its sub-columns, columns without a group span both heading rows, and only grouped columns have a second-row heading', () => {
    const grouped: Column<Row>[] = [
      { key: 'name', caption: 'Name', stickyLeft: true },
      { key: 'city', caption: 'City', group: 'Place' }, { key: 'qty', caption: 'Qty', group: 'Place' },
      { key: 'color', caption: 'Action', stickyRight: true },
    ];
    render(<UiVariantContext.Provider value="modern"><DataGrid columns={grouped} data={rows} rowKey={(r) => r.id} /></UiVariantContext.Provider>);
    const head = document.querySelectorAll('thead tr');
    expect(head).toHaveLength(2);
    expect(Array.from(head[0]!.children).map((th) => `${th.textContent}|${th.getAttribute('colspan') ?? ''}|${th.getAttribute('rowspan') ?? ''}`)).toEqual(['Name||2', 'Place|2|', 'Action||2']);
    expect(Array.from(head[1]!.children).map((th) => th.textContent)).toEqual(['City', 'Qty']);
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveClass('is-sticky-l');
    expect(screen.getAllByRole('cell')[0]).toHaveClass('is-sticky-l'); // the pinned column is pinned in the rows too
  });
});

