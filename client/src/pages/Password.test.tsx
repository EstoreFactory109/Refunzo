import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import Password from './Password';

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let passwordCorrect: boolean;
let changeAnswer: { status: number; text: string };
let updateStatus: number;
const OK = { isUserLoggedIn: true, isUserAmazonConnected: true };
const PID = '99999999-0000-0000-0000-000000000001';

beforeEach(() => {
  calls = [];
  passwordCorrect = true;
  changeAnswer = { status: 200, text: JSON.stringify({ result: true }) };
  updateStatus = 200;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input).replace('/app/api/', '');
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === 'Authentication/get/profile') return new Response(JSON.stringify({ id: PID, name: 'Ann', email: 'ann@example.com' }));
    if (url === 'Authentication/update/profile') return new Response('', { status: updateStatus });
    if (url.startsWith('Settings/password/correct')) return new Response(JSON.stringify({ result: passwordCorrect }));
    if (url === 'Settings/change/password') return new Response(changeAnswer.text, { status: changeAnswer.status });
    return new Response('');
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(initial: Record<string, unknown> = OK) {
  return render(
    <MemoryRouter initialEntries={['/profile']}>
      <SessionProvider initial={initial}>
        <Routes>
          <Route path="/" element={<div>login page</div>} />
          <Route path="/profile" element={<Password />} />
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}
const urls = () => calls.map((c) => `${c.method} ${c.url}`);

async function fillPasswords(current: string, next: string, conf: string) {
  await userEvent.type(screen.getByLabelText('Current Password'), current);
  await userEvent.type(screen.getByLabelText('New Password'), next);
  await userEvent.type(screen.getByLabelText('Confirm Password'), conf);
}

describe('Password (profile)', () => {
  it('redirects to / when not logged in', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('loads the profile into the form', async () => {
    renderPage();
    expect(await screen.findByDisplayValue('Ann')).toBeInTheDocument();
    expect(screen.getByDisplayValue('ann@example.com')).toBeInTheDocument();
    expect(urls()).toEqual(['GET Authentication/get/profile']);
  });

  describe('profile form', () => {
    it('validates name and email on submit only', async () => {
      renderPage();
      const name = await screen.findByLabelText('Name');
      const email = screen.getByLabelText('Email');
      await userEvent.clear(name);
      expect(screen.queryByText('Name is required.')).not.toBeInTheDocument(); // Manual mode: nothing before a submit
      await userEvent.clear(email);
      await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
      expect(await screen.findByText('Name is required.')).toBeInTheDocument();
      expect(screen.getByText('Email is required.')).toBeInTheDocument();
      await userEvent.type(name, 'Bob');
      await userEvent.type(email, 'bob@nowhere');
      await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
      expect(await screen.findByText('Invalid email format.')).toBeInTheDocument();
      expect(screen.queryByText('Name is required.')).not.toBeInTheDocument();
      expect(name).toHaveClass('is-valid');
      expect(urls()).toEqual(['GET Authentication/get/profile']);
    });

    it('posts the profile and shows the success message', async () => {
      renderPage();
      const name = await screen.findByLabelText('Name');
      await userEvent.clear(name);
      await userEvent.type(name, 'Bob');
      await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
      expect(await screen.findByText('Profile updated successfully.')).toBeInTheDocument();
      expect(calls.at(-1)).toEqual({ method: 'POST', url: 'Authentication/update/profile', body: { id: PID, name: 'Bob', email: 'ann@example.com' } });
    });

    it('shows "Failed to update profile." for a non-success answer', async () => {
      updateStatus = 500;
      renderPage();
      await screen.findByDisplayValue('Ann');
      await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
      expect(await screen.findByText('Failed to update profile.')).toBeInTheDocument();
    });
  });

  describe('change password', () => {
    it('requires all three fields without calling the server for the empty current password', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Current Password is required.')).toBeInTheDocument();
      expect(screen.getByText('New Password is required.')).toBeInTheDocument();
      expect(screen.getByText('Confirm Password is required.')).toBeInTheDocument();
      expect(urls()).toEqual(['GET Authentication/get/profile']);
    });

    it('checks the current password with a POST (body, not the URL)', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('pässword', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      await screen.findByText('Password successfully changed.');
      expect(urls()[1]).toBe('POST Settings/password/correct');
    });

    it('shows "Incorrect Current Password." and does not post', async () => {
      passwordCorrect = false;
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('wrong', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Incorrect Current Password.')).toBeInTheDocument();
      expect(calls.some((c) => c.url === 'Settings/change/password')).toBe(false);
    });

    it.each(['abcdefg1!', 'ABCDEFG1!', 'Abcdefgh1', 'Ab1!'])('rejects the weak new password %s', async (pw) => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', pw, pw);
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
      expect(calls.some((c) => c.url === 'Settings/change/password')).toBe(false);
    });

    it('accepts exactly 8 characters with upper, lower and special', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'short1!A', 'short1!A');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      await screen.findByText('Password successfully changed.');
    });

    it('rejects a confirmation that differs', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'Abcdef1!', 'Abcdef1?');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Passwords do not match!')).toBeInTheDocument();
      expect(calls.some((c) => c.url === 'Settings/change/password')).toBe(false);
    });

    it('posts the plain passwords, shows the success text (green) and clears the fields', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      const msg = await screen.findByText('Password successfully changed.');
      expect(msg.closest('.ui-alert')).toHaveClass('tone-green');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(calls.at(-1)).toEqual({ method: 'POST', url: 'Settings/change/password', body: { existingPassword: 'cur', newPassword: 'Abcdef1!', confirmPassword: 'Abcdef1!' } });
      for (const l of ['Current Password', 'New Password', 'Confirm Password']) {
        expect(screen.getByLabelText(l)).toHaveValue('');
        expect(screen.getByLabelText(l)).not.toHaveClass('is-valid');
      }
    });

    it('uses the shared rule: "-" is a special character', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'Abcdefg1-', 'Abcdefg1-');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      await screen.findByText('Password successfully changed.');
    });

    it('a 429 / 400 answer shows a readable message (an error), the spinner stops and the message is cleared on retry', async () => {
      changeAnswer = { status: 429, text: JSON.stringify({ title: 'Too Many Requests' }) };
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      const msg = await screen.findByText('Too many attempts, please try again later.');
      expect(msg.closest('.ui-alert')).not.toHaveClass('tone-green');
      expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts, please try again later.');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      changeAnswer = { status: 400, text: JSON.stringify({ title: 'x', errors: { newPassword: ['Too weak.'] } }) };
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Too weak.')).toBeInTheDocument();
      expect(screen.queryByText('Too many attempts, please try again later.')).not.toBeInTheDocument();
    });

    it('a failing password/correct check (429) does not leave the spinner on', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      renderPage();
      await screen.findByDisplayValue('Ann');
      vi.mocked(fetch).mockImplementation(async () => new Response('', { status: 429 }));
      await fillPasswords('cur', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      vi.mocked(console.error).mockRestore();
    });

    it('shows "Something went wrong." when the server answers false or without a result', async () => {
      changeAnswer = { status: 200, text: JSON.stringify({ result: false }) };
      renderPage();
      await screen.findByDisplayValue('Ann');
      await fillPasswords('cur', 'Abcdef1!', 'Abcdef1!');
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
      changeAnswer = { status: 200, text: 'null' };
      await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
      await waitFor(() => expect(calls.filter((c) => c.url === 'Settings/change/password')).toHaveLength(2));
      expect(screen.getByText('Something went wrong.')).toBeInTheDocument();
    });

    it('toggles the visibility of each password field', async () => {
      renderPage();
      await screen.findByDisplayValue('Ann');
      const current = screen.getByLabelText('Current Password');
      expect(current).toHaveAttribute('type', 'password');
      await userEvent.click(screen.getAllByRole('button', { name: 'Show password' })[0]!);
      expect(current).toHaveAttribute('type', 'text');
      expect(screen.getByLabelText('New Password')).toHaveAttribute('type', 'password');
    });
  });
});
