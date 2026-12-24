import { screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Index from './Index';
import * as helpers from './authHelpers';
import { mockFetch, renderAt, type Call } from './authTestUtils';
import { pickValue } from '../test/uiHelpers';

vi.mock('./authHelpers', async (orig) => ({ ...(await orig<typeof import('./authHelpers')>()), hardNavigate: vi.fn() }));
vi.mock('../lib/externalNav', () => ({ navigateExternal: vi.fn() }));
import { navigateExternal } from '../lib/externalNav';

const REGIONS = [{ id: '1', region: 'USA', visibleName: 'United States' }, { id: '2', region: 'GBR', visibleName: 'United Kingdom' }];
const APP_STORE = '997E9C25-DBC7-4B2A-8117-7C3C80D579C0'.toLowerCase();
const ZERO = '00000000-0000-0000-0000-000000000000';
const PERSON = '11111111-2222-3333-4444-555555555555';

let calls: Call[];
let login: { status?: number; body?: unknown; text?: string } | undefined;
let dup = false, otpSend: unknown = true, otpVerify: unknown = true, create: unknown = PERSON, consent: unknown = { url: 'https://sellercentral.amazon.com/consent' };
let otpSendStatus = 200, createStatus = 200, consentStatus = 200;

beforeEach(() => {
  login = { body: { personId: PERSON, emailId: 'a@b.com', tokenCount: 2, name: 'Ann' } };
  dup = false; otpSend = true; otpVerify = true; create = PERSON; consent = { url: 'https://sellercentral.amazon.com/consent' };
  otpSendStatus = 200; createStatus = 200; consentStatus = 200;
  vi.mocked(helpers.hardNavigate).mockClear();
  calls = mockFetch((c) => {
    if (c.url === 'Authentication/regions/all') return { body: REGIONS };
    if (c.url.startsWith('Authentication/account/duplicate/check')) return { body: { result: dup } };
    if (c.url.startsWith('Authentication/Send/VerifyEmail')) return { status: otpSendStatus, body: otpSend };
    if (c.url.startsWith('Authentication/Person/VerifyEmailOTP')) return { body: otpVerify };
    if (c.url === 'Authentication/account/create') return { status: createStatus, body: create };
    if (c.url === 'Authentication/perform/login') return login;
    if (c.url.startsWith('Authentication/consent/url')) return { status: consentStatus, body: consent };
    return undefined;
  });
});
afterEach(() => vi.unstubAllGlobals());

// only the open tab's panel is rendered, so both helpers are "the panel in front"
const signIn = () => within(screen.getByRole('tabpanel'));
const signUp = () => within(screen.getByRole('tabpanel'));
const openSignUp = () => userEvent.click(screen.getByRole('tab', { name: 'Create Account' }));
const renderSignUp = async () => { renderAt(<Index />); await openSignUp(); };
const path = () => screen.getByTestId('path').textContent;
const session = () => JSON.parse(screen.getByTestId('session').textContent!);

async function fillLogin(email = 'a@b.com', pw = 'secret') {
  const u = userEvent.setup();
  await u.type(signIn().getByPlaceholderText('Email Address'), email);
  await u.type(signIn().getByPlaceholderText('Password'), pw);
  await u.click(signIn().getByRole('button', { name: 'Sign In' }));
}

describe('Index: sign in', () => {
  it('asks for nothing on start (the regions are only needed by the last sign-up step) and shows Sign In as the active tab', async () => {
    renderAt(<Index />);
    expect(await screen.findByRole('tab', { name: 'Sign In' })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    expect(screen.getByRole('tab', { name: 'Sign In' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Create Account' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Welcome back');
    expect(document.title).toBe('Refunzo - eStore Factory');
  });

  it('switches tabs', async () => {
    renderAt(<Index />);
    await openSignUp();
    expect(screen.getByRole('tab', { name: 'Create Account' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Create your account');
    expect(screen.queryByText('Welcome back')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Sign In' }));
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Welcome back');
  });

  it('shows both required messages on an empty submit and does not call the API', async () => {
    renderAt(<Index />);
    await userEvent.click(signIn().getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByText('Email is required!')).toBeInTheDocument();
    expect(screen.getByText('Password is required!')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Authentication/perform/login')).toBe(false);
  });

  it('Amazon-connected user: POSTs the credentials, stores the session and goes to /dashboard', async () => {
    renderAt(<Index />);
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/dashboard'));
    expect(calls.find((c) => c.url === 'Authentication/perform/login')).toMatchObject({ method: 'POST', body: { email: 'a@b.com', password: 'secret', rememberMe: false } });
    expect(session()).toEqual({ l: true, a: true, n: 'Ann', i: PERSON });
  });

  it('user without a token: logged in, not connected, name and id stored, goes to /home', async () => {
    login = { body: { personId: PERSON, emailId: 'a@b.com', tokenCount: 0, name: 'Ann' } };
    renderAt(<Index />);
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/home'));
    expect(session()).toEqual({ l: true, a: false, n: 'Ann', i: PERSON });
  });

  it('honours a returnUrl client-side (no full page load) for TokenCount 0 and > 0', async () => {
    login = { body: { personId: PERSON, emailId: 'a@b.com', tokenCount: 0, name: 'Ann' } };
    const { unmount } = renderAt(<Index />, '/?returnUrl=/app/cases');
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/cases'));
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
    expect(session()).toMatchObject({ l: true, n: 'Ann' });
    unmount();

    login = { body: { personId: PERSON, emailId: 'a@b.com', tokenCount: 3, name: 'Ann' } };
    renderAt(<Index />, '/?ReturnURL=/app/cases');
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/cases'));
  });

  it('ignores a returnUrl that does not start with / or points to another host', async () => {
    const { unmount } = renderAt(<Index />, '/?returnUrl=cases');
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/dashboard'));
    unmount();
    renderAt(<Index />, '/?returnUrl=' + encodeURIComponent('//evil.example/x'));
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/dashboard'));
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
  });

  it('App Store login goes to /confirmation', async () => {
    login = { body: { personId: APP_STORE, emailId: 'a@b.com', tokenCount: 0, name: 'Ann' } };
    renderAt(<Index />);
    await fillLogin();
    await waitFor(() => expect(path()).toBe('/confirmation'));
  });

  it('wrong credentials (TokenCount -1): error message, session cleared', async () => {
    login = { body: { personId: ZERO, emailId: '', tokenCount: -1, name: null } };
    // signed out at load: a person already signed in never sees this form (the page takes them into the app)
    renderAt(<Index />, '/');
    await fillLogin();
    expect(await screen.findByText('Username and/or Password are not correct.')).toBeInTheDocument();
    expect(session()).toMatchObject({ l: false, a: false });
    expect(path()).toBe('/');
  });

  it('a 400 problem document shows its errors text and does not log in', async () => {
    login = { status: 400, body: { title: 'One or more validation errors occurred.', status: 400, errors: { email: ['The email field is required.'] } } };
    renderAt(<Index />);
    await fillLogin();
    expect(await screen.findByText('The email field is required.')).toBeInTheDocument();
    expect(path()).toBe('/');
    expect(session().l).toBe(false);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a 400 without errors shows a generic message; a 429 asks to try later', async () => {
    login = { status: 400, body: { title: 'bad', status: 400 } };
    renderAt(<Index />);
    await fillLogin();
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    login = { status: 429, body: { title: 'Too Many Requests', status: 429 } };
    await userEvent.click(signIn().getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(session().l).toBe(false);
  });

  it('a non-JSON answer or a body without the login fields is an error, not a login', async () => {
    login = { status: 200, text: '<html>oops</html>' };
    renderAt(<Index />);
    await fillLogin();
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    login = { body: { title: 'x' } };
    await userEvent.click(signIn().getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(calls.filter((c) => c.url === 'Authentication/perform/login')).toHaveLength(2));
    expect(screen.getByText('Something went wrong.')).toBeInTheDocument();
    expect(path()).toBe('/');
    expect(session().l).toBe(false);
  });

  it('the login error message is cleared on the next attempt', async () => {
    login = { body: { personId: ZERO, emailId: '', tokenCount: -1, name: null } };
    renderAt(<Index />);
    await fillLogin();
    expect(await screen.findByText('Username and/or Password are not correct.')).toBeInTheDocument();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    login = { body: { personId: PERSON, emailId: 'a@b.com', tokenCount: 1, name: 'Ann' } };
    const fetchFn = vi.mocked(fetch);
    const original = fetchFn.getMockImplementation()!;
    fetchFn.mockImplementation(async (...a) => { await gate; return original(...a); });
    await userEvent.click(signIn().getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(screen.queryByText('Username and/or Password are not correct.')).not.toBeInTheDocument());
    release();
    await waitFor(() => expect(path()).toBe('/dashboard'));
  });

  it('Forgot Password? goes to /forgot-password', async () => {
    renderAt(<Index />);
    await userEvent.click(screen.getByText('Forgot Password?'));
    expect(path()).toBe('/forgot-password');
  });
});

describe('Index: sign up', () => {
  const email = () => signUp().getByPlaceholderText('Email Address');

  async function toOtpPage(u = userEvent.setup()) {
    await u.type(email(), 'new@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    await screen.findByText('OTP sent successfully! Please check your email.');
    return u;
  }
  async function toFirstPage() {
    const u = await toOtpPage();
    await u.type(signUp().getByPlaceholderText('Enter OTP'), '123456');
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    await signUp().findByPlaceholderText('Full Name');
    return u;
  }
  async function fillDetails(u: ReturnType<typeof userEvent.setup>) {
    await u.type(signUp().getByPlaceholderText('Full Name'), 'Jane Doe');
    await u.type(signUp().getByPlaceholderText('Password'), 'Passw0rd!');
    await u.type(signUp().getByPlaceholderText('Confirm Password'), 'Passw0rd!');
    await pickValue('Country code', '+44');
    await u.type(signUp().getByPlaceholderText('MobileNumber'), '1234567890');
  }

  it('e-mail step validation messages', async () => {
    await renderSignUp();
    const u = userEvent.setup();
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Email is required.')).toBeInTheDocument();
    await u.type(email(), 'nope');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Please enter email in valid format.')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('Authentication/account/duplicate'))).toBe(false);
  });

  it('existing account is rejected after the duplicate check', async () => {
    dup = true;
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(email(), 'old@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Account already exists, please use Login.')).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toContain('Authentication/account/duplicate/check?email=old%40user.com');
    expect(calls.some((c) => c.url.startsWith('Authentication/Send/VerifyEmail'))).toBe(false);
  });

  it('Send OTP shows the OTP page and the info message', async () => {
    await renderSignUp();
    await toOtpPage();
    expect(calls.map((c) => c.url)).toContain('Authentication/Send/VerifyEmail');
    expect(signUp().getByPlaceholderText('Enter OTP')).toBeInTheDocument();
    expect(signUp().queryByRole('button', { name: 'Send OTP' })).not.toBeInTheDocument(); // only the current step is rendered
  });

  it('the e-mail is URL-encoded in the duplicate check ("+" and "&" survive)', async () => {
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(email(), 'a+b&c@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    await screen.findByText('OTP sent successfully! Please check your email.');
    expect(calls.map((c) => c.url)).toContain('Authentication/account/duplicate/check?email=a%2Bb%26c%40user.com');
    expect(calls.find((c) => c.url === 'Authentication/Send/VerifyEmail')!.body).toEqual({ email: 'a+b&c@user.com' });
  });

  it('once sign-up is on eStore Factory (403 SELF_SERVE_CLOSED), Send OTP goes there and shows no OTP page', async () => {
    vi.mocked(navigateExternal).mockClear();
    otpSendStatus = 403; otpSend = { code: 'SELF_SERVE_CLOSED', message: 'New Refunzo accounts are created on eStore Factory.', url: 'https://app.esf.test/sign-up/' };
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(email(), 'new@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/sign-up/'));
    expect(signUp().queryByPlaceholderText('Enter OTP')).not.toBeInTheDocument();
    expect(screen.queryByText('OTP sent successfully! Please check your email.')).not.toBeInTheDocument();
  });

  it('a rate-limited Send OTP (429) shows a readable message and stops the spinner', async () => {
    otpSendStatus = 429; otpSend = { title: 'Too Many Requests', status: 429 };
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(email(), 'new@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(signUp().getByRole('button', { name: 'Send OTP' })).toBeEnabled(); // still on the e-mail step, ready for another try
  });

  it('Send OTP answered false shows the error (typo kept)', async () => {
    otpSend = false;
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(email(), 'new@user.com');
    await u.click(signUp().getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('Somthing went wrong.')).toBeInTheDocument();
  });

  it('OTP must be 6 digits long before the server is asked', async () => {
    await renderSignUp();
    const u = await toOtpPage();
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    await u.type(signUp().getByPlaceholderText('Enter OTP'), '12345');
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    expect(calls.some((c) => c.url.startsWith('Authentication/Person/VerifyEmailOTP'))).toBe(false);
  });

  it('the OTP is a 6-digit string: "-12345" is rejected, a leading 0 is accepted', async () => {
    await renderSignUp();
    const u = await toOtpPage();
    const box = signUp().getByPlaceholderText('Enter OTP');
    await u.type(box, '-12345');
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('Authentication/Person/VerifyEmailOTP'))).toBe(false);
    await u.clear(box);
    await u.type(box, '012345');
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    await waitFor(() => expect(calls.find((c) => c.url === 'Authentication/Person/VerifyEmailOTP')).toMatchObject({ body: { email: 'new@user.com', otp: 12345 } }));
    await waitFor(() => expect(screen.queryByText('OTP is required or entered OTP is invalid.')).not.toBeInTheDocument());
  });

  it('a wrong OTP shows the error, a right one opens the details page', async () => {
    otpVerify = false;
    await renderSignUp();
    const u = await toOtpPage();
    await u.type(signUp().getByPlaceholderText('Enter OTP'), '654321');
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    expect(await screen.findByText('OTP is required or entered OTP is invalid.')).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toContain('Authentication/Person/VerifyEmailOTP');

    otpVerify = true;
    await u.click(signUp().getByRole('button', { name: 'Verify OTP' }));
    await waitFor(() => expect(screen.queryByText('OTP is required or entered OTP is invalid.')).not.toBeInTheDocument());
  });

  it('Back returns to the e-mail page and clears the "OTP sent" message', async () => {
    await renderSignUp();
    const u = await toOtpPage();
    await u.click(signUp().getByRole('button', { name: 'Back' }));
    expect(signUp().getByRole('button', { name: 'Send OTP' })).toBeInTheDocument();
    expect(screen.queryByText('OTP sent successfully! Please check your email.')).not.toBeInTheDocument();
  });

  it('details page: every validation message', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('Name is required.')).toBeInTheDocument();
    expect(screen.getByText('Password is required.')).toBeInTheDocument();
    expect(screen.getByText('Confirm Password is required.')).toBeInTheDocument();
    expect(screen.getByText('Please select a country code.')).toBeInTheDocument();

    await u.type(signUp().getByPlaceholderText('Full Name'), 'Jane');
    await u.type(signUp().getByPlaceholderText('Password'), 'password');
    await u.type(signUp().getByPlaceholderText('Confirm Password'), 'other');
    await pickValue('Country code', '+91');
    await u.type(signUp().getByPlaceholderText('MobileNumber'), '12ab');
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('Please enter full name.')).toBeInTheDocument();
    expect(screen.getByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match!')).toBeInTheDocument();
    expect(screen.getByText('Please enter a valid mobile number (numeric only).')).toBeInTheDocument();

    fireEvent.change(signUp().getByPlaceholderText('MobileNumber'), { target: { value: '12345' } });
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('Mobile number must be between 10 and 15 digits.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Authentication/account/create')).toBe(false);
  });

  it('creates the account and shows the region page', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await signUp().findByRole('button', { name: 'Connect Amazon' });
    expect(calls.find((c) => c.url === 'Authentication/account/create')).toMatchObject({
      method: 'POST',
      body: { name: 'Jane Doe', email: 'new@user.com', password: 'Passw0rd!', confirmPassword: 'Passw0rd!', region: '', countryCode: '+44', mobileNumber: '1234567890' },
    });
    expect(path()).toBe('/');
    expect(session()).toEqual({ l: true, a: false, n: 'Jane Doe', i: PERSON }); // the new account is logged in
  });

  it('a 400 from account/create shows the server\'s errors text and stops the spinner', async () => {
    createStatus = 400; create = { title: 'One or more validation errors occurred.', status: 400, errors: { email: ['The e-mail address has not been verified.'] } };
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('The e-mail address has not been verified.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(session().l).toBe(false);
  });

  it('sign-up uses the shared password rule (e.g. "-" counts as special, "Passw0rd" without one does not)', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await u.type(signUp().getByPlaceholderText('Full Name'), 'Jane Doe');
    await u.type(signUp().getByPlaceholderText('Password'), 'Passw0rd');
    await u.type(signUp().getByPlaceholderText('Confirm Password'), 'Passw0rd');
    await pickValue('Country code', '+44');
    await u.type(signUp().getByPlaceholderText('MobileNumber'), '1234567890');
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    await u.type(signUp().getByPlaceholderText('Password'), '-');
    await u.type(signUp().getByPlaceholderText('Confirm Password'), '-');
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await waitFor(() => expect(calls.find((c) => c.url === 'Authentication/account/create')).toMatchObject({ body: { password: 'Passw0rd-' } }));
  });

  it('an empty person id means the e-mail is already in use', async () => {
    create = ZERO;
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    expect(await screen.findByText('Email id is already in use, please login.')).toBeInTheDocument();
  });

  it('the App Store id goes to /confirmation', async () => {
    create = APP_STORE;
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await waitFor(() => expect(path()).toBe('/confirmation'));
  });

  it('Connect Amazon requests the consent url for the chosen region and leaves the SPA', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await signUp().findByRole('button', { name: 'Connect Amazon' });
    expect(calls.filter((c) => c.url === 'Authentication/regions/all')).toHaveLength(1); // fetched when this step opened, once
    await waitFor(() => expect(signUp().getByRole('combobox', { name: 'Region' })).toBeEnabled());
    await u.click(signUp().getByRole('combobox', { name: 'Region' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['United States', 'United Kingdom']);
    await u.keyboard('{Escape}');
    await pickValue('Region', 'GBR');
    await u.click(signUp().getByRole('button', { name: 'Connect Amazon' }));
    await waitFor(() => expect(helpers.hardNavigate).toHaveBeenCalledWith('https://sellercentral.amazon.com/consent'));
    expect(calls.map((c) => c.url)).toContain('Authentication/consent/url?region=GBR');
  });

  it('Connect Amazon without a region shows "Please select a region!" and asks nothing', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await signUp().findByRole('button', { name: 'Connect Amazon' });
    await u.click(signUp().getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('Please select a region!')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('Authentication/consent/url'))).toBe(false);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a failing consent url request shows an error and stops the spinner', async () => {
    consentStatus = 400; consent = { title: 'bad', status: 400, errors: { region: ['The region field is required.'] } };
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await signUp().findByRole('button', { name: 'Connect Amazon' });
    await pickValue('Region', 'GBR');
    await u.click(signUp().getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('The region field is required.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
  });

  it('Go to Home navigates to /home', async () => {
    await renderSignUp();
    const u = await toFirstPage();
    await fillDetails(u);
    await u.click(signUp().getByRole('button', { name: 'Sign Up' }));
    await signUp().findByRole('button', { name: 'Go to Home' });
    await u.click(signUp().getByRole('button', { name: 'Go to Home' }));
    expect(path()).toBe('/home');
  });
});

describe('Index: the new card', () => {
  it('Enter in the password field submits the sign-in form; the eye button shows and hides the password', async () => {
    renderAt(<Index />);
    const u = userEvent.setup();
    const pw = screen.getByPlaceholderText('Password');
    expect(pw).toHaveAttribute('type', 'password');
    await u.click(screen.getByRole('button', { name: 'Show password' }));
    expect(pw).toHaveAttribute('type', 'text');
    await u.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(pw).toHaveAttribute('type', 'password');
    await u.type(screen.getByPlaceholderText('Email Address'), 'a@b.com');
    await u.type(pw, 'secret{Enter}');
    await waitFor(() => expect(path()).toBe('/dashboard'));
  });

  it('the sign-up step indicator follows the wizard (Email, Verify, Details, Connect) and the password rule is a visible hint', async () => {
    await renderSignUp();
    const current = () => screen.getAllByRole('listitem').find((li) => li.getAttribute('aria-current') === 'step')!.textContent;
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1Email', '2Verify', '3Details', '4Connect']);
    expect(current()).toBe('1Email');
    const u = userEvent.setup();
    await u.type(screen.getByPlaceholderText('Email Address'), 'new@user.com');
    await u.click(screen.getByRole('button', { name: 'Send OTP' }));
    await screen.findByPlaceholderText('Enter OTP');
    expect(current()).toBe('2Verify');
    await u.type(screen.getByPlaceholderText('Enter OTP'), '123456{Enter}');
    await screen.findByPlaceholderText('Full Name');
    expect(current()).toBe('3Details');
    expect(screen.getByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Show password' })).toHaveLength(2);
  });

  it('the OTP box takes digits only up to six characters and is text with a numeric keypad', async () => {
    await renderSignUp();
    const u = userEvent.setup();
    await u.type(screen.getByPlaceholderText('Email Address'), 'new@user.com');
    await u.click(screen.getByRole('button', { name: 'Send OTP' }));
    const box = await screen.findByPlaceholderText('Enter OTP');
    expect(box).toHaveAttribute('inputmode', 'numeric');
    expect(box).toHaveAttribute('maxlength', '6');
    expect(box).toHaveFocus();
  });
});

