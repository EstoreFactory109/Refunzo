import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataGrid, type Column, type ServerGridQuery } from './DataGrid';
import { UiVariantContext } from '../ui/variant';

interface Row { id: string; name: string; qty: number }
const cols: Column<Row>[] = [{ key: 'name', caption: 'Name' }, { key: 'qty', caption: 'Qty' }, { key: 'act', caption: 'Action', sortable: false, filterable: false }];
const rows: Row[] = [{ id: '1', name: 'Alpha', qty: 5 }, { id: '2', name: 'Beta', qty: 7 }];

function setup(extra: Partial<React.ComponentProps<typeof DataGrid<Row>>> = {}, server: { total: number; page?: number } = { total: 42 }) {
  const onQuery = vi.fn<(q: ServerGridQuery) => void>();
  const ui = (s: { total: number; page?: number }) => (
    <UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} server={{ ...s, onQuery }} {...extra} /></UiVariantContext.Provider>
  );
  const r = render(ui(server));
  return { onQuery, rerender: (s: { total: number; page?: number }) => r.rerender(ui(s)) };
}

describe('DataGrid server mode', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks for the first page at once, shows the rows it was given untouched, and the count and footer from the server total', async () => {
    const { onQuery } = setup();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: '', filters: {}, sort: null });
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('42 records')).toBeInTheDocument();
    expect(screen.getByText('Showing Rows 1 to 10 of 42')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 5' })).toBeInTheDocument(); // 42 rows / 10 = 5 pages
  });

  it('does not search or filter the given rows itself (the server did)', async () => {
    setup();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'zzz' } });
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('typing waits 300 ms and sends one query; page, sort and page size go at once', async () => {
    const { onQuery } = setup();
    await act(async () => { vi.advanceTimersByTime(1); });
    onQuery.mockClear();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'ab' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'abc' } });
    await act(async () => { vi.advanceTimersByTime(299); });
    expect(onQuery).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(2); });
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: 'abc', filters: {}, sort: null });
    onQuery.mockClear();
    fireEvent.click(screen.getByText('Qty'));
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: 'abc', filters: {}, sort: { key: 'qty', dir: 'asc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onQuery).toHaveBeenLastCalledWith({ page: 2, pageSize: 10, search: 'abc', filters: {}, sort: { key: 'qty', dir: 'asc' } });
    fireEvent.change(screen.getByLabelText('Page size'), { target: { value: '25' } });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 25, search: 'abc', filters: {}, sort: { key: 'qty', dir: 'asc' } });
  });

  it('column filters go to the server (after the typing pause) and count in the badge', async () => {
    const { onQuery } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    fireEvent.change(screen.getByLabelText('Filter Name'), { target: { value: 'be' } });
    await act(async () => { vi.advanceTimersByTime(301); });
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: '', filters: { name: 'be' }, sort: null });
    expect(screen.getByLabelText('1 active filters')).toBeInTheDocument();
  });

  it('follows the page the server answered with (it clamps a page past the end) without asking again', async () => {
    const { onQuery, rerender } = setup({}, { total: 42, page: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Page 5' }));
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onQuery).toHaveBeenLastCalledWith(expect.objectContaining({ page: 5 }));
    onQuery.mockClear();
    rerender({ total: 12, page: 2 }); // the list got shorter: the server returned page 2
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(onQuery).not.toHaveBeenCalled();
    expect(screen.getByText('Showing Rows 11 to 12 of 12')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows placeholder rows only while the first page is loading, and keeps rows on screen during later fetches', () => {
    const { container } = render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={[]} rowKey={(r: Row) => r.id} loading server={{ total: 0, onQuery: vi.fn() }} /></UiVariantContext.Provider>);
    expect(container.querySelectorAll('tr.ui-skel-row').length).toBeGreaterThan(0);
    const later = render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} loading server={{ total: 2, onQuery: vi.fn() }} /></UiVariantContext.Provider>);
    expect(later.container.querySelectorAll('tr.ui-skel-row')).toHaveLength(0);
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
  });

  it('also asks for the first page under React StrictMode (which runs effects twice in development)', async () => {
    const onQuery = vi.fn();
    render(<StrictMode><UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} server={{ total: 2, onQuery }} /></UiVariantContext.Provider></StrictMode>);
    await act(async () => { vi.advanceTimersByTime(5); });
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: '', filters: {}, sort: null });
  });
});
