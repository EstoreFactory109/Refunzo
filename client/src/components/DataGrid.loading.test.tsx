import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DataGrid, type Column } from './DataGrid';
import { UiVariantContext } from '../ui/variant';

interface Row { id: string; name: string; qty: number }
const cols: Column<Row>[] = [{ key: 'name', caption: 'Name' }, { key: 'qty', caption: 'Qty' }, { key: 'act', caption: 'Action', stickyRight: true, render: () => <span>menu</span> }];
const data: Row[] = [{ id: '1', name: 'Alpha', qty: 5 }, { id: '2', name: 'Beta', qty: 7 }];
const grid = (rows: Row[], loading: boolean) => (
  <UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} loading={loading} /></UiVariantContext.Provider>
);

describe('DataGrid loading placeholder (modern look)', () => {
  it('while loading with no rows yet: header, search and Filters stay, placeholder rows replace "No records", the count and footer are placeholders', () => {
    const { container } = render(grid([], true));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filters/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Name/ })).toBeInTheDocument();
    expect(screen.queryByText('No records to display')).not.toBeInTheDocument();
    expect(screen.queryByText(/records?$/)).not.toBeInTheDocument();
    expect(container.querySelectorAll('tr.ui-skel-row')).toHaveLength(8);
    expect(container.querySelector('tbody')).toHaveAttribute('aria-busy', 'true');
    // the placeholders are decoration: nothing for a screen reader to read in them
    for (const r of container.querySelectorAll('tr.ui-skel-row')) expect(r).toHaveAttribute('aria-hidden', 'true');
  });

  it('when the answer is an empty list, "No records" shows (and the placeholders are gone)', () => {
    const { container, rerender } = render(grid([], true));
    rerender(grid([], false));
    expect(screen.getByText('No records to display')).toBeInTheDocument();
    expect(container.querySelectorAll('tr.ui-skel-row')).toHaveLength(0);
    expect(screen.getByText('0 records')).toBeInTheDocument();
  });

  it('a reload with rows already shown keeps the rows (no placeholders)', () => {
    const { container } = render(grid(data, true));
    expect(container.querySelectorAll('tr.ui-skel-row')).toHaveLength(0);
    expect(within(container.querySelector('tbody')!).getAllByRole('row')).toHaveLength(2);
    expect(screen.getByText('2 records')).toBeInTheDocument();
  });

  it('shows no more placeholder rows than the page size (a page size of 2 gives 2)', () => {
    const { container } = render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={[]} rowKey={(r: Row) => r.id} loading pageSizes={[2]} defaultPageSize={2} showPageSizes={false} /></UiVariantContext.Provider>);
    expect(container.querySelectorAll('tr.ui-skel-row')).toHaveLength(2);
  });

  it('the classic look ignores `loading`', () => {
    render(<DataGrid columns={cols} data={[]} rowKey={(r: Row) => r.id} loading />);
    expect(screen.getByText('No records to display')).toBeInTheDocument();
  });
});
