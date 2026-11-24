import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ResetPassword from './ResetPassword';
import { mockFetch, renderAt } from './authTestUtils';

afterEach(() => vi.unstubAllGlobals());
const path = () => screen.getByTestId('path').textContent;
const page = (url = '/reset-password/a%40b.com') =>
  renderAt(<Routes><Route path="/reset-password/:email" element={<ResetPassword />} /><Route path="*" element={null} /></Routes>, url);

async function fill(u: ReturnType<typeof userEvent.setup>, otp: string, pw = 'Passw0rd!', conf = pw) {
  if (otp) await u.type(screen.getByPlaceholderText('OTP'), otp);
  await u.type(screen.getByPlaceholderText('Password'), pw);
  await u.type(screen.getByPlaceholderText('Confirm Password'), conf);
}

describe('ResetPassword', () => {
  it('shows the unescaped e-mail in a disabled box', () => {
    mockFetch(() => undefined);
    page();
    const box = screen.getByPlaceholderText('Email') as HTMLInputElement;
    expect(box.value).toBe('a@b.com');
    expect(box).toBeDisabled();
  });

  it('empty submit: OTP and password messages', async () => {
    const calls = mockFetch(() => undefined);
    page();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    expect(screen.getByText('New Password is required.')).toBeInTheDocument();
    expect(screen.getByText('Confirm Password is required.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Email')).not.toHaveClass('is-valid');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('weak password and mismatch', async () => {
    mockFetch(() => undefined);
    page();
    const u = userEvent.setup();
    await fill(u, '123456', 'password', 'different');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match!')).toBeInTheDocument();
    expect(screen.queryByText('OTP is required or entered OTP is invalid.')).not.toBeInTheDocument();
  });

  it('a short OTP is invalid', async () => {
    mockFetch(() => undefined);
    page();
    const u = userEvent.setup();
    await fill(u, '12345');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
  });

  it('success: POSTs the model and goes to /', async () => {
    const calls = mockFetch((c) => (c.url === 'Settings/reset/password' ? { body: { result: true } } : undefined));
    page();
    const u = userEvent.setup();
    await fill(u, '123456');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(path()).toBe('/'));
    expect(calls[0]).toMatchObject({ method: 'POST', body: { email: 'a@b.com', otp: 123456, newPassword: 'Passw0rd!', confirmPassword: 'Passw0rd!' } });
  });

  it('server says false: "Something went wrong." and stays', async () => {
    mockFetch(() => ({ body: { result: false } }));
    page();
    const u = userEvent.setup();
    await fill(u, '123456');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    expect(path()).toBe('/reset-password/a%40b.com');
  });

  it('a 400 problem document also ends as "Something went wrong."', async () => {
    mockFetch(() => ({ status: 400, body: { title: 'bad' } }));
    page();
    const u = userEvent.setup();
    await fill(u, '123456');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
  });

  it('special characters unique to this page count (e.g. "-")', async () => {
    const calls = mockFetch(() => ({ body: { result: true } }));
    page();
    const u = userEvent.setup();
    await fill(u, '123456', 'Passw0rd-');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it('an encoded e-mail in the route is decoded once ("+" survives) and posted as is', async () => {
    const calls = mockFetch(() => ({ body: { result: true } }));
    page('/reset-password/a%2Bb%40c.com');
    expect((screen.getByPlaceholderText('Email') as HTMLInputElement).value).toBe('a+b@c.com');
    const u = userEvent.setup();
    await fill(u, '123456');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(calls[0]).toMatchObject({ body: { email: 'a+b@c.com' } }));
  });

  it('the OTP is a 6-digit string: a leading 0 works, "-12345" and a non-numeric code do not (no exception)', async () => {
    const calls = mockFetch(() => ({ body: { result: true } }));
    page();
    const u = userEvent.setup();
    await fill(u, '-12345');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    await u.clear(screen.getByPlaceholderText('OTP'));
    await u.type(screen.getByPlaceholderText('OTP'), 'abcdef');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
    await u.clear(screen.getByPlaceholderText('OTP'));
    await u.type(screen.getByPlaceholderText('OTP'), '012345');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(calls[0]).toMatchObject({ body: { otp: 12345 } }));
  });

  it('a 429 says "Too many attempts..." and a 400 with errors shows them; the spinner stops', async () => {
    mockFetch(() => ({ status: 429, body: { title: 'Too Many Requests' } }));
    page();
    const u = userEvent.setup();
    await fill(u, '123456');
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    mockFetch(() => ({ status: 400, body: { title: 'x', errors: { otp: ['The otp field must be a whole number.'] } } }));
    await u.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('The otp field must be a whole number.')).toBeInTheDocument();
    expect(screen.queryByText('Too many attempts, please try again later.')).not.toBeInTheDocument();
  });

  it('Resend? goes back to /forgot-password', async () => {
    mockFetch(() => undefined);
    page();
    await userEvent.click(screen.getByText('Resend?'));
    expect(path()).toBe('/forgot-password');
  });
});
