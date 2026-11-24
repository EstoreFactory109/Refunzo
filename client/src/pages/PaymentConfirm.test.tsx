import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import PaymentConfirm from './PaymentConfirm';

let calls: { method: string; url: string; body: unknown }[];
let status: number;

beforeEach(() => {
  calls = [];
  status = 200;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response('', { status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); window.history.pushState({}, '', '/'); });

const renderPage = () => render(<MemoryRouter><SessionProvider><PaymentConfirm /></SessionProvider></MemoryRouter>);

const RETURN = '/app/paymentconfirm?payment_intent=pi_123&payment_intent_client_secret=pi_123_secret_abc&redirect_status=succeeded';

describe('PaymentConfirm', () => {
  it('says "saving" while the card is stored, then the thank-you text with a sign-in link to /app (no session needed)', async () => {
    window.history.pushState({}, '', RETURN);
    renderPage();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText(/successfully added/)).not.toBeInTheDocument(); // not before the store call answered
    expect(await screen.findByText('Thank you! Your Payment Method is successfully added to Refunzo.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/app');
  });

  it('stores the card with only the payment intent and client secret from the query (the server takes the person from the session)', async () => {
    window.history.pushState({}, '', RETURN);
    renderPage();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      method: 'POST', url: '/app/api/settings/store/credit/card',
      body: { paymentIntentId: 'pi_123', clientSecretId: 'pi_123_secret_abc' },
    });
    await screen.findByText(/successfully added/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a failed store (e.g. no session: 401) shows the error and NOT the success text', async () => {
    status = 401;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.history.pushState({}, '', '/app/paymentconfirm?payment_intent=pi_123&payment_intent_client_secret=s');
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your payment method could not be stored. Please log in and add it again.');
    expect(screen.queryByText(/successfully added/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toBeInTheDocument();
    vi.mocked(console.error).mockRestore();
  });

  it('does not post when a query parameter is missing: a neutral page with the sign-in link', async () => {
    vi.useFakeTimers();
    window.history.pushState({}, '', '/app/paymentconfirm?payment_intent=pi_123');
    renderPage();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Nothing to confirm here' })).toBeInTheDocument();
    expect(screen.queryByText(/successfully added/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toBeInTheDocument();
  });
});
