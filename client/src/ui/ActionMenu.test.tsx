import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ActionMenu, type ActionItem } from './ActionMenu';

const make = (over: Partial<Record<'edit' | 'del' | 'colour', ReturnType<typeof vi.fn>>> = {}) => {
  const fns = { edit: over.edit ?? vi.fn(), del: over.del ?? vi.fn(), colour: over.colour ?? vi.fn() };
  const items: ActionItem[] = [
    { label: 'Edit', icon: 'fa-pen', onSelect: fns.edit },
    { label: 'Delete', icon: 'fa-trash', danger: true, onSelect: fns.del },
    { kind: 'divider' },
    { kind: 'colours', value: 1, onChange: fns.colour },
  ];
  return { fns, ui: <><button>outside</button><ActionMenu items={items} /></> };
};
const dots = () => screen.getByRole('button', { name: 'Actions' });

describe('ActionMenu (three dots)', () => {
  it('is closed at first; a click on the dots opens a menu of the actions', async () => {
    render(make().ui);
    expect(dots()).toHaveAttribute('aria-haspopup', 'menu');
    expect(dots()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await userEvent.click(dots());
    expect(dots()).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Actions' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Delete']);
    expect(within(menu).getByRole('radiogroup', { name: 'Colour' })).toBeInTheDocument();
    expect(within(menu).getByRole('radio', { name: 'Colour: Red' })).toBeChecked();
  });

  it('choosing an item runs it once and closes the menu', async () => {
    const { fns, ui } = make();
    render(ui);
    await userEvent.click(dots());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(fns.del).toHaveBeenCalledTimes(1);
    expect(fns.edit).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a colour dot reports the colour and closes the menu', async () => {
    const { fns, ui } = make();
    render(ui);
    await userEvent.click(dots());
    await userEvent.click(screen.getByRole('radio', { name: 'Colour: Green' }));
    expect(fns.colour).toHaveBeenCalledWith(3);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keyboard: the first item gets focus, arrows move (and wrap), Escape closes and returns to the dots', async () => {
    render(make().ui);
    await userEvent.click(dots());
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: 'Colour: Default' }).closest('[role="menu"]')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(dots()).toHaveFocus();
  });

  it('Enter on a focused item runs it; the arrow key on the closed dots opens the menu', async () => {
    const { fns, ui } = make();
    render(ui);
    dots().focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(fns.edit).toHaveBeenCalledTimes(1);
  });

  it('a click outside closes it; a second click on the dots closes it too', async () => {
    render(make().ui);
    await userEvent.click(dots());
    await userEvent.click(screen.getByText('outside'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await userEvent.click(dots());
    await userEvent.click(dots());
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a "checked" choice is a radio item with a tick; a disabled item cannot be chosen; the label names the button and the menu', async () => {
    const onA = vi.fn(), onB = vi.fn();
    render(<ActionMenu label="Actions for alpha" items={[
      { label: 'Set Active', checked: true, disabled: true, onSelect: onA },
      { label: 'Set Inactive', checked: false, onSelect: onB },
    ]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for alpha' }));
    expect(screen.getByRole('menu', { name: 'Actions for alpha' })).toBeInTheDocument();
    const active = screen.getByRole('menuitemradio', { name: 'Set Active' });
    expect(active).toBeChecked();
    expect(active).toBeDisabled();
    await userEvent.click(active);
    expect(onA).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Set Inactive' }));
    expect(onB).toHaveBeenCalledTimes(1);
  });

  it('a link item is a real link (new tab when external), and a click closes the menu', async () => {
    render(<ActionMenu items={[{ kind: 'link', label: 'View Case', icon: 'fa-external-link-alt', href: 'https://sc.example/case/1', external: true }, { kind: 'link', label: 'Download', href: '/api/file/1' }]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    const view = screen.getByRole('menuitem', { name: 'View Case' });
    expect(view).toHaveAttribute('href', 'https://sc.example/case/1');
    expect(view).toHaveAttribute('target', '_blank');
    expect(view).toHaveAttribute('rel', 'noopener noreferrer');
    const dl = screen.getByRole('menuitem', { name: 'Download' });
    expect(dl).toHaveAttribute('href', '/api/file/1');
    expect(dl).not.toHaveAttribute('target');
    dl.addEventListener('click', (e) => e.preventDefault());
    await userEvent.click(dl);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
