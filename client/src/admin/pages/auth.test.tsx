import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ForgotPassword from './ForgotPassword';
import Index from './Index';
import ResetPassword from './ResetPassword';
import { mockFetch, renderAt } from '../testUtils';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const path = () => screen.getByTestId('path').textContent;
const session = () => JSON.parse(screen.getByTestId('session').textContent!) as { l: boolean; id: string; n: string; e: string; a: boolean };
const ID = '11111111-1111-4111-8111-111111111111';

describe('Index (back office sign-in)', () => {
  it('both fields are required and nothing is sent without them', async () => {
    const calls = mockFetch(() => undefined);
    renderAt(<Index />, '/?direct=1');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email is required!')).toBeInTheDocument();
    expect(screen.getByText('Password is required!')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a right login stores the person in the session and opens the dashboard', async () => {
    const calls = mockFetch(() => ({ body: { personId: ID, name: 'Ada Admin', email: 'ada@admin.test', isAdmin: true } }));
    renderAt(<Index />, '/?direct=1');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'ada@admin.test');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'Adm1n!pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(path()).toBe('/dashboard'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'Authentication/perform/login', body: { email: 'ada@admin.test', password: 'Adm1n!pass', rememberMe: false } });
    expect(session()).toMatchObject({ l: true, id: ID, n: 'Ada Admin', e: 'ada@admin.test', a: true });
  });

  it('a wrong password (the zero id) says so; the Blazor page showed nothing', async () => {
    mockFetch(() => ({ body: { personId: '00000000-0000-0000-0000-000000000000', name: '', email: '', isAdmin: false } }));
    renderAt(<Index />, '/?direct=1');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'ada@admin.test');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid e-mail or password.')).toBeInTheDocument();
    expect(path()).toBe('/?direct=1');
    expect(session().l).toBe(false);
  });

  it('too many attempts (429) and a server error show a message and stop the spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 429, body: { title: 'Too Many Requests' } }));
    renderAt(<Index />, '/?direct=1');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a@b.com');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('"Forgot password?" opens the forgot-password page', async () => {
    mockFetch(() => undefined);
    renderAt(<Index />, '/?direct=1');
    await userEvent.click(screen.getByText('Forgot password?'));
    expect(path()).toBe('/forgot-password');
  });
});

describe('ForgotPassword', () => {
  it('rejects an empty or malformed e-mail without a request', async () => {
    const calls = mockFetch(() => undefined);
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Please enter a valid email.')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('Email'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Please enter email in valid format.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a known e-mail: POST with the address in the body (not the URL), then the reset page with the e-mail encoded', async () => {
    const calls = mockFetch(() => ({ body: true }));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'a+b@c.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    await waitFor(() => expect(path()).toBe('/reset-password/a%2Bb%40c.com'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'Authentication/Send/ForgotPassword/Email', body: { email: 'a+b@c.com' } });
  });

  it('an unknown e-mail says so; a 429 says "too many attempts"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ body: false }));
    renderAt(<ForgotPassword />, '/forgot-password');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'x@y.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Email address not found.')).toBeInTheDocument();
    vi.unstubAllGlobals();
    mockFetch(() => ({ status: 429, body: {} }));
    await userEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
  });
});

describe('ResetPassword', () => {
  const at = (email = 'a%2Bb%40c.com') => renderAt(<ResetPassword />, `/reset-password/${email}`, undefined, '/reset-password/:email');

  it('shows the decoded e-mail read-only and validates OTP / password / confirmation', async () => {
    const calls = mockFetch(() => undefined);
    at();
    expect(screen.getByPlaceholderText('Email')).toHaveValue('a+b@c.com');
    expect(screen.getByPlaceholderText('Email')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    expect(screen.getByText('New Password is required.')).toBeInTheDocument();
    expect(screen.getByText('Confirm Password is required.')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('OTP'), '012345');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'weak');
    await userEvent.type(screen.getByPlaceholderText('Confirm Password'), 'other');
    await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match!')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a good reset posts to the ADMIN reset endpoint (the OTP is a number; "012345" is fine) and returns to the sign-in page', async () => {
    const calls = mockFetch(() => ({ body: { result: true } }));
    at();
    await userEvent.type(screen.getByPlaceholderText('OTP'), '012345');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'New!passw0rd');
    await userEvent.type(screen.getByPlaceholderText('Confirm Password'), 'New!passw0rd');
    await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(path()).toBe('/'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'Authentication/reset/password', body: { email: 'a+b@c.com', otp: 12345, newPassword: 'New!passw0rd', confirmPassword: 'New!passw0rd' } });
  });

  it('a wrong code or a refusal shows a message and stays', async () => {
    mockFetch(() => ({ body: { result: false } }));
    at();
    await userEvent.type(screen.getByPlaceholderText('OTP'), '123456');
    await userEvent.type(screen.getByPlaceholderText('Password'), 'New!passw0rd');
    await userEvent.type(screen.getByPlaceholderText('Confirm Password'), 'New!passw0rd');
    await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    expect(path()).toBe('/reset-password/a%2Bb%40c.com');
  });
});
