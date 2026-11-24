import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ResetPassword from './ResetPassword';
import Tickets from './Tickets';
import { LostInventory } from './reconciliation';
import { SIGNED_IN, mockFetch, renderAt, pickColour } from '../testUtils';
import { loadCustomerThirdParty } from '../../thirdParty';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const A = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('admin page fixes (client ADMIN_QUIRKS, 2026-11-19)', () => {
  it('Tickets: the colour select is back; it posts, recolours the row and sends no other call', async () => {
    const t = { ticketId: 'T1', personId: A, personName: 'Alpha Co', readableTicketId: 7, ticketSubject: 'subj', status: 'OPEN', isArchived: false, highlightColor: 0, creationDate: '2026-03-04T10:00:00' };
    const calls = mockFetch((c) => (c.url === 'Ticket/my/active' ? { body: [t] } : c.url === 'Ticket/my/archived' ? { body: [] } : c.method === 'POST' ? { body: '' } : undefined));
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    await screen.findByText('subj');
    await pickColour(1);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([expect.objectContaining({ url: 'Ticket/highlight/T1/1' })]);
    expect(screen.getByText('subj').closest('tr')!.style.getPropertyValue('background-color')).toBe('red');
  });

  it('Tickets: a refused colour change shows a message and reloads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let loads = 0;
    const t = { ticketId: 'T1', personId: A, personName: 'Alpha Co', readableTicketId: 7, ticketSubject: 'subj', status: 'OPEN', isArchived: false, highlightColor: 0, creationDate: '2026-03-04T10:00:00' };
    mockFetch((c) => (c.url === 'Ticket/my/active' ? (loads++, { body: [t] }) : c.url === 'Ticket/my/archived' ? { body: [] } : c.method === 'POST' ? { status: 500 } : undefined));
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    await screen.findByText('subj');
    await pickColour(2);
    expect(await screen.findByText(/Changing the colour failed/)).toBeInTheDocument();
    await waitFor(() => expect(loads).toBeGreaterThanOrEqual(2)); // asked again
  });

  it('ResetPassword: says a code was sent only "if this e-mail has an account" (the server no longer tells)', async () => {
    mockFetch(() => undefined);
    renderAt(<ResetPassword />, '/reset-password/x%40y.com', undefined, '/reset-password/:email');
    expect(screen.getByText('If this e-mail has an account, a code was sent to it.')).toBeInTheDocument();
  });

  it('a user without any granted client is told why the page is empty', async () => {
    mockFetch((c) => (c.url === 'Person/clients' || c.url === 'Person/merchants' || c.url === 'LostInventory/grid/view/model' ? { body: [] } : undefined));
    renderAt(<LostInventory />, '/lost', { ...SIGNED_IN, isAdmin: false });
    expect(await screen.findByText(/No clients are assigned to you yet/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Client')).not.toBeInTheDocument();
  });
});

describe('third-party scripts', () => {
  it('Stripe and the Google tag are added once, by the customer start-up only, when the browser is idle (not before)', async () => {
    document.head.querySelectorAll('script').forEach((s) => s.remove());
    loadCustomerThirdParty();
    loadCustomerThirdParty();
    expect(document.head.querySelectorAll('script')).toHaveLength(0); // nothing competes with the first paint
    await vi.waitFor(() => expect(document.head.querySelectorAll('script')).toHaveLength(2));
    const srcs = [...document.head.querySelectorAll('script')].map((s) => s.src);
    expect(srcs).toEqual(['https://js.stripe.com/v3/', 'https://www.googletagmanager.com/gtag/js?id=G-W7GLVCG9FR']);
    expect((window as unknown as { dataLayer: unknown[] }).dataLayer.length).toBeGreaterThan(0);
  });

  it('ensureStripe resolves at once when Stripe is there, waits for the script load otherwise, and rejects (and can retry) when the script fails', async () => {
    const w = window as unknown as { Stripe?: unknown };
    document.head.querySelectorAll('script').forEach((s) => s.remove());
    vi.resetModules();
    const { ensureStripe: ensure } = await import('../../thirdParty'); // a fresh module: no earlier load is remembered
    w.Stripe = () => undefined;
    await expect(ensure()).resolves.toBeUndefined();
    delete w.Stripe;
    let done = false;
    const p = ensure().then(() => { done = true; });
    const tag = document.head.querySelector('script[src="https://js.stripe.com/v3/"]')!;
    expect(done).toBe(false);
    w.Stripe = () => undefined;
    tag.dispatchEvent(new Event('load'));
    await p;
    expect(done).toBe(true);
    delete w.Stripe;
    tag.remove();
    vi.resetModules();
    const fresh = await import('../../thirdParty');
    const failing = fresh.ensureStripe();
    document.head.querySelector('script[src="https://js.stripe.com/v3/"]')!.dispatchEvent(new Event('error'));
    await expect(failing).rejects.toThrow();
    // the failed script is gone and the next call tries again with a fresh one
    void fresh.ensureStripe().catch(() => undefined);
    expect(document.head.querySelectorAll('script[src="https://js.stripe.com/v3/"]')).toHaveLength(1);
    document.head.querySelectorAll('script').forEach((s) => s.remove());
  });

  it('index.html itself no longer carries them (so /admin pages never load them)', async () => {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync('index.html', 'utf8');
    expect(html).not.toContain('js.stripe.com');
    expect(html).not.toContain('googletagmanager');
  });
});
