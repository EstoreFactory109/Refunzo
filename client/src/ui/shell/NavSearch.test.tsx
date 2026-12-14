import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { NavSearch, getMatches } from './NavSearch';
import { CUSTOMER_SEARCH } from '../../searchablePages';

const labels = (q: string) => getMatches(CUSTOMER_SEARCH, q).map((e) => e.label);

describe('getMatches (the sidebar search, SellerQI rules)', () => {
  it('finds a page by its name or by what it is about', () => {
    expect(labels('fee protector')[0]).toBe('Fee Protector');
    expect(labels('claims')).toContain('Cases');
    expect(labels('connect amazon')[0]).toBe('Add Amazon Accounts');
  });
  it('allows a typo in longer words, but not in short ones', () => {
    expect(labels('shipmnts')).toContain('All Shipments');
    expect(labels('csx')).toEqual([]); // 3 letters: exact only
  });
  it('ranks the entry whose own name matches above keyword-only matches', () => {
    expect(labels('reports')[0]).toBe('Reports');
  });
  it('nothing for nothing typed', () => {
    expect(getMatches(CUSTOMER_SEARCH, '   ')).toEqual([]);
  });
});

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }
const renderSearch = () => render(
  <MemoryRouter initialEntries={['/dashboard']}>
    <NavSearch entries={CUSTOMER_SEARCH} />
    <Routes><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);

describe('NavSearch', () => {
  it('lists the matches under the box and Enter opens the best one', async () => {
    renderSearch();
    const box = screen.getByRole('combobox', { name: 'Search pages' });
    await userEvent.type(box, 'archived');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    expect(within(list).getAllByRole('option')[0]).toHaveTextContent('Archived tickets · Tickets tab');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('where')).toHaveTextContent('/tickets?tab=archived');
    expect(box).toHaveValue('');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
  it('the arrow keys pick another result; Escape closes the list', async () => {
    renderSearch();
    const box = screen.getByRole('combobox', { name: 'Search pages' });
    await userEvent.type(box, 'tickets');
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options.length).toBeGreaterThan(1);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', options[1]!.id);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.keyboard('{Enter}'); // Enter with the list closed: the best match
    expect(screen.getByTestId('where')).toHaveTextContent('/tickets');
  });
  it('says so when nothing matches; clicking a result opens it', async () => {
    renderSearch();
    const box = screen.getByRole('combobox', { name: 'Search pages' });
    await userEvent.type(box, 'zzzzzz');
    expect(await screen.findByText('Nothing matches that. Try another word.')).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, 'password');
    await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /Profile/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/profile');
  });
});
