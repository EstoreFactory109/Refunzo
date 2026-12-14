import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DataGrid, type Column } from './DataGrid';
import { UiVariantContext } from '../ui/variant';

interface Row { id: string; name: string }
const cols: Column<Row>[] = [{ key: 'name', caption: 'Name' }];
const rows: Row[] = [{ id: '1', name: 'Alpha' }];
const picker = <label>Seller account <select aria-label="Seller account"><option>ALL</option></select></label>;

describe('DataGrid toolbar (the page filters)', () => {
  it('modern look: sits in the table card top row, after search and Filters, as on Bid-Bison', () => {
    const { container } = render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} toolbar={picker} /></UiVariantContext.Provider>);
    const select = screen.getByRole('combobox', { name: 'Seller account' });
    const bar = container.querySelector('.ui-grid .ui-grid-bar')!;
    expect(bar).toContainElement(select);
    const tools = select.closest('.ui-grid-tools')!;
    expect(bar.querySelector('.ui-search')!.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll('.ui-toolbar')).toHaveLength(0);
  });

  it('classic look: still shown, in its own box above the table', () => {
    const { container } = render(<DataGrid columns={cols} data={rows} rowKey={(r) => r.id} toolbar={picker} />);
    expect(container.querySelector('.ui-toolbar')).toContainElement(screen.getByRole('combobox', { name: 'Seller account' }));
  });

  it('no toolbar: no empty filter area', () => {
    const { container } = render(<UiVariantContext.Provider value="modern"><DataGrid columns={cols} data={rows} rowKey={(r) => r.id} /></UiVariantContext.Provider>);
    expect(container.querySelector('.ui-grid-tools')).toBeNull();
  });
});
