/** Test helpers for the shared UI components (searchable dropdown, three-dots menu, colour picker); used by the admin and the customer page tests. */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** Opens the searchable dropdown named `label` and picks the option whose VALUE is `value` (the dropdown's options carry `data-value`). */
export async function pickValue(label: string, value: string): Promise<void> {
  await userEvent.click(screen.getByRole('combobox', { name: label }));
  const opt = document.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`);
  if (!opt) throw new Error(`no option with value ${value} in "${label}"`);
  await userEvent.click(opt);
}
/** The value currently chosen in the searchable dropdown named `label`. */
export const comboValue = (label: string): string | null => screen.getByRole('combobox', { name: label }).getAttribute('data-value');

/** Opens the three-dots menu of the `index`-th row (all of them are named "Actions…"). */
export async function openActions(index = 0): Promise<void> {
  await userEvent.click(screen.getAllByRole('button', { name: /^Actions/ })[index]!);
}
/** Opens the row's three-dots menu and clicks the item (menuitem / menuitemradio) with that name. */
export async function chooseAction(name: string | RegExp, index = 0): Promise<void> {
  await openActions(index);
  await userEvent.click(screen.getByRole(/^Set /.test(String(name)) ? 'menuitemradio' : 'menuitem', { name }));
}

const COLOUR_NAMES = ['Default', 'Red', 'Yellow', 'Green'];
/** Picks colour `n` (0..3) in the three-dots menu of the `index`-th row. */
export async function pickColour(n: number, index = 0): Promise<void> {
  await openActions(index);
  await userEvent.click(screen.getByRole('radio', { name: `Colour: ${COLOUR_NAMES[n]}` }));
}
/** The colour (0..3) that is on in the `index`-th row's menu (opens it and closes it again), or -1. */
export async function colourOn(index = 0): Promise<number> {
  await openActions(index);
  const on = COLOUR_NAMES.findIndex((n) => screen.getByRole('radio', { name: `Colour: ${n}` }).getAttribute('aria-checked') === 'true');
  await userEvent.keyboard('{Escape}');
  return on;
}

/** Opens the "Filters" row of a modern grid (once) and returns nothing; the per-column filter boxes are only rendered while it is open. */
export async function openFilters(): Promise<void> {
  const btn = screen.getByRole('button', { name: /Filters/ });
  if (btn.getAttribute('aria-pressed') !== 'true') await userEvent.click(btn);
}
