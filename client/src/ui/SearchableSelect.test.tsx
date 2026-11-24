import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SearchableSelect, type SelectOption } from './SearchableSelect';

const OPTIONS: SelectOption[] = [
  { value: 'a', label: 'Alpha Store' }, { value: 'b', label: 'Beta Shop' }, { value: 'g', label: 'Gamma Goods' }, { value: 'x', label: 'alphabet inc' },
];

function Harness({ onChange = () => undefined, initial = 'b', ...rest }: { onChange?: (v: string) => void; initial?: string } & Partial<React.ComponentProps<typeof SearchableSelect>>) {
  const [v, setV] = useState(initial);
  return <><button>outside</button><SearchableSelect ariaLabel="Merchant" options={OPTIONS} value={v} onChange={(x) => { setV(x); onChange(x); }} {...rest} /></>;
}
const box = () => screen.getByRole('combobox', { name: 'Merchant' });

describe('SearchableSelect', () => {
  it('shows the chosen label (or the placeholder) and is closed at first', () => {
    render(<Harness />);
    expect(box()).toHaveTextContent('Beta Shop');
    expect(box()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    render(<Harness initial="" placeholder="Pick one" />);
    expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('Pick one');
  });

  it('opens on click with every option and a focused search box; the chosen one is marked', async () => {
    render(<Harness />);
    await userEvent.click(box());
    expect(box()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('searchbox', { name: 'Search Merchant' })).toHaveFocus();
    expect(screen.getByRole('option', { name: /Beta Shop/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('typing narrows the list ("contains", ignoring case) and says when nothing matches', async () => {
    render(<Harness />);
    await userEvent.click(box());
    await userEvent.type(screen.getByRole('searchbox'), 'ALPHA');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alpha Store', 'alphabet inc']);
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('a click on an option picks it, closes the list and reports the VALUE', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(box());
    await userEvent.click(screen.getByRole('option', { name: 'Gamma Goods' }));
    expect(onChange).toHaveBeenCalledWith('g');
    expect(box()).toHaveTextContent('Gamma Goods');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(box()).toHaveFocus();
  });

  it('keyboard: Arrow keys move, Enter picks, Home / End jump, Escape closes without choosing', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} initial="a" />);
    await userEvent.click(box());
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Gamma Goods' })).toHaveClass('is-active');
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('option', { name: 'alphabet inc' })).toHaveClass('is-active');
    await userEvent.keyboard('{Home}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('b');
    await userEvent.click(box());
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(box()).toHaveFocus();
  });

  it('Enter in the search box picks the first match', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(box());
    await userEvent.type(screen.getByRole('searchbox'), 'gam{Enter}');
    expect(onChange).toHaveBeenCalledWith('g');
  });

  it('a click outside closes it; the arrow key on the closed button opens it', async () => {
    render(<Harness />);
    await userEvent.click(box());
    await userEvent.click(screen.getByText('outside'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    box().focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('disabled does not open; searchThreshold hides the search box for short lists', async () => {
    const { unmount } = render(<Harness disabled />);
    await userEvent.click(box());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    unmount();
    render(<Harness searchThreshold={10} />);
    await userEvent.click(box());
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });
});
