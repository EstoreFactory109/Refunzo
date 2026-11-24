import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ForgotPassword from './ForgotPassword';
import { mockFetch, renderAt } from './authTestUtils';

afterEach(() => vi.unstubAllGlobals());
const path = () => screen.getByTestId('path').textContent;

describe('ForgotPassword', () => {
  it('empty e-mail', async () => {
    const calls = mockFetch(() => undefined);
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Please enter a valid email.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('invalid format', async () => {
    const calls = mockFetch(() => undefined);
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Please enter email in valid format.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('known e-mail: POST with the e-mail, then goes to the reset page', async () => {
    const calls = mockFetch((c) => (c.url.startsWith('Authentication/Send/ForgotPassword/Email') ? { body: true } : undefined));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a@b.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    await waitFor(() => expect(path()).toBe('/reset-password/a%40b.com'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'Authentication/Send/ForgotPassword/Email', body: { email: 'a@b.com' } });
  });

  it('the e-mail is URL-encoded in the reset route ("+" survives)', async () => {
    mockFetch(() => ({ body: true }));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a+b@c.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    await waitFor(() => expect(path()).toBe('/reset-password/a%2Bb%40c.com'));
  });

  it('a rate-limited request (429) shows a readable message and stops the spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 429, body: { title: 'Too Many Requests' } }));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a@b.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(path()).toBe('/forgot-password');
    vi.mocked(console.error).mockRestore();
  });

  it('unknown e-mail: "Email address not found."', async () => {
    mockFetch(() => ({ body: false }));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a@b.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Email address not found.')).toBeInTheDocument();
    expect(path()).toBe('/forgot-password');
  });

  it('Back goes to the login page', async () => {
    mockFetch(() => undefined);
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(path()).toBe('/');
  });
});
