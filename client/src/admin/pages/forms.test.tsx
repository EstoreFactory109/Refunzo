import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BackendPersonTokensAccess from './BackendPersonTokensAccess';
import EditTickets from './EditTickets';
import Profile from './Profile';
import Tickets from './Tickets';
import { SIGNED_IN, mockFetch, renderAt, type Call, pickValue, chooseAction, openActions } from '../testUtils';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
const Z = '00000000-0000-0000-0000-000000000000';
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002';
const T1 = 'cccccccc-0000-4000-8000-000000000001', T2 = 'cccccccc-0000-4000-8000-000000000002';
const TK = 'dddddddd-0000-4000-8000-000000000001', TK2 = 'dddddddd-0000-4000-8000-000000000002';
const path = () => screen.getByTestId('path').textContent;

describe('Tickets', () => {
  const t = (id: string, over: Record<string, unknown> = {}) => ({ ticketId: id, personId: A, personName: 'Alpha Co', readableTicketId: 7, ticketSubject: `subj ${id}`, status: 'OPEN', isArchived: false, highlightColor: 0, creationDate: '2026-03-04T10:00:00', ...over });

  it('shows Active (with the client and date) and Archived tabs, and the create button', async () => {
    mockFetch((c) => (c.url === 'Ticket/my/active' ? { body: [t('T1')] } : c.url === 'Ticket/my/archived' ? { body: [t('T2', { isArchived: true })] } : undefined));
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    expect(await screen.findByText('subj T1')).toBeInTheDocument();
    expect(screen.getByText('Alpha Co')).toBeInTheDocument();
    expect(screen.getByText('04-Mar-2026')).toBeInTheDocument();
    expect(screen.getByText('Create New Ticket').closest('a')).toHaveAttribute('href', `/edittickets/${Z}`);
    await userEvent.click(screen.getByText('Archived'));
    expect(screen.getAllByText('subj T2').length).toBeGreaterThan(0);
    await openActions();
    expect(screen.getByRole('menuitem', { name: 'Make Active' })).toBeInTheDocument();
  });

  it('View/Update opens the ticket; Archive posts and reloads the lists', async () => {
    let archived = false;
    const calls = mockFetch((c) => {
      if (c.url === 'Ticket/my/active') return { body: archived ? [] : [t('T1')] };
      if (c.url === 'Ticket/my/archived') return { body: archived ? [t('T1', { isArchived: true })] : [] };
      if (c.url.startsWith('Ticket/make/archived/')) { archived = true; return { body: true }; }
      return undefined;
    });
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    await screen.findByText('subj T1');
    await chooseAction('Archive');
    await waitFor(() => expect(screen.queryByText('subj T1')).not.toBeInTheDocument()); // it left the Active list ...
    await userEvent.click(screen.getByRole('tab', { name: /Archived/ }));
    await openActions();
    expect(screen.getByRole('menuitem', { name: 'Make Active' })).toBeInTheDocument(); // ... and is in the Archived one
    expect(calls.find((c) => c.url.startsWith('Ticket/make/archived/'))).toMatchObject({ method: 'POST', url: 'Ticket/make/archived/T1' });
  });

  it('View/Update navigates to the edit page', async () => {
    mockFetch((c) => (c.url === 'Ticket/my/active' ? { body: [t('T1')] } : { body: [] }));
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    await screen.findByText('subj T1');
    await chooseAction('View/Update');
    expect(path()).toBe('/edittickets/T1');
  });

  it('a refused archive shows a message and the lists stay consistent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch((c) => (c.url === 'Ticket/my/active' ? { body: [t('T1')] } : c.url === 'Ticket/my/archived' ? { body: [] } : c.method === 'POST' ? { status: 500 } : undefined));
    renderAt(<Tickets />, '/tickets', SIGNED_IN);
    await screen.findByText('subj T1');
    await chooseAction('Archive');
    expect(await screen.findByText(/Archiving the ticket failed/)).toBeInTheDocument();
    expect(screen.getByText('subj T1')).toBeInTheDocument();
  });
});

describe('EditTickets', () => {
  const det = (id: string, over: Record<string, unknown> = {}) => ({ ticketDetailsId: id, messageFrom: 'Cleo Client', messageTime: '2026-03-04T10:05:00', message: `hello ${id}`, isAttchment: false, isUser: true, attachment: null, fileName: '', ...over });
  const ticket = (over: Record<string, unknown> = {}) => ({ ticketId: 'T1', readableTicketId: 7, ticketSubject: 'Fee question', status: 'OPEN', ticketDetails: [det('D1'), det('D2', { messageFrom: 'Ada Admin', isUser: false, isAttchment: true, fileName: 'f.pdf' })], ...over });
  const at = (id: string) => renderAt(<EditTickets />, `/edittickets/${id}`, SIGNED_IN, '/edittickets/:ticketId');
  const TID = '11111111-1111-4111-8111-111111111111';

  it('existing ticket: the conversation (who / when), the attachment link, and a reply form', async () => {
    mockFetch((c) => (c.url === `Ticket/edit/ticket/${TID}` ? { body: ticket() } : undefined));
    at(TID);
    expect(await screen.findByText('hello D1')).toBeInTheDocument();
    expect(screen.getByText('Fee question')).toBeInTheDocument();
    expect(screen.getByText('Cleo Client · 04-Mar-2026 10:05')).toBeInTheDocument();
    expect(screen.getByText('Ticket #7')).toBeInTheDocument();
    expect(screen.getByText('f.pdf').closest('a')).toHaveAttribute('href', '/admin/api/Ticket/download/attachment/D2');
    expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();
  });

  it('a reply needs a message; a good reply posts (with the close flag), reloads and clears the form', async () => {
    let n = 1;
    const calls = mockFetch((c) => {
      if (c.url === `Ticket/edit/ticket/${TID}`) return { body: ticket({ ticketDetails: [det(`D${n}`)] }) };
      if (c.url === 'Ticket/update') { n++; return { body: true }; }
      return undefined;
    });
    at(TID);
    await screen.findByText('hello D1');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('Message is required.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Ticket/update')).toBe(false);
    await userEvent.type(screen.getByLabelText('Message'), 'Working on it');
    await userEvent.click(screen.getByLabelText('Close Ticket'));
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('hello D2');
    expect(calls.find((c) => c.url === 'Ticket/update')).toMatchObject({ method: 'POST', body: { ticketId: TID, conversation: 'Working on it', isClosed: true, attachmentData: '', fileName: '' } });
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });

  it('a closed ticket has no reply form; a failed reply says so', async () => {
    mockFetch((c) => (c.url === `Ticket/edit/ticket/${TID}` ? { body: ticket({ status: 'CLOSED' }) } : undefined));
    at(TID);
    await screen.findByText('hello D1');
    expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument();
  });

  it('a refused reply shows "Error updating ticket."', async () => {
    mockFetch((c) => (c.url === `Ticket/edit/ticket/${TID}` ? { body: ticket() } : c.url === 'Ticket/update' ? { status: 400 } : undefined));
    at(TID);
    await screen.findByText('hello D1');
    await userEvent.type(screen.getByLabelText('Message'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('Error updating ticket.')).toBeInTheDocument();
  });

  it('the empty Guid is the create form: no ticket is fetched, the client list is, and the client / subject / message are required', async () => {
    const calls = mockFetch((c) => (c.url === 'Person/clients' ? { body: [{ personId: A, clientName: 'Alpha Co', isClient: 1 }, { personId: Z, clientName: 'All Clients', isClient: 1 }] } : undefined));
    at(Z);
    expect(await screen.findByText('Create New Ticket')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('Ticket/edit/'))).toBe(false);
    await userEvent.click(screen.getByRole('combobox', { name: 'Client' }));
    await screen.findByRole('option', { name: 'Alpha Co' });
    expect(screen.queryByRole('option', { name: 'All Clients' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Please choose a client.')).toBeInTheDocument();
    await pickValue('Client', A);
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Subject is required.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Subject'), 'Hello');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Message is required.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Ticket/create/new')).toBe(false);
  });

  it('create: posts the client / subject / message and goes back to the list; a refusal says so', async () => {
    const calls = mockFetch((c) => (c.url === 'Person/clients' ? { body: [{ personId: A, clientName: 'Alpha Co', isClient: 1 }] } : c.url === 'Ticket/create/new' ? { body: TID } : undefined));
    at(Z);
    await userEvent.click(screen.getByRole('combobox', { name: 'Client' }));
    await screen.findByRole('option', { name: 'Alpha Co' });
    await userEvent.keyboard('{Escape}');
    await pickValue('Client', A);
    await userEvent.type(screen.getByLabelText('Subject'), 'Hello');
    await userEvent.type(screen.getByLabelText('Message'), 'Body');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(path()).toBe('/tickets'));
    expect(calls.find((c) => c.url === 'Ticket/create/new')).toMatchObject({ method: 'POST', body: { personId: A, ticketSubject: 'Hello', ticketConversation: 'Body', attachment: '', fileName: '' } });
  });

  it('create refused (400): a readable message', async () => {
    mockFetch((c) => (c.url === 'Person/clients' ? { body: [{ personId: A, clientName: 'Alpha Co', isClient: 1 }] } : c.url === 'Ticket/create/new' ? { status: 400 } : undefined));
    at(Z);
    await userEvent.click(screen.getByRole('combobox', { name: 'Client' }));
    await screen.findByRole('option', { name: 'Alpha Co' });
    await userEvent.keyboard('{Escape}');
    await pickValue('Client', A);
    await userEvent.type(screen.getByLabelText('Subject'), 'Hello');
    await userEvent.type(screen.getByLabelText('Message'), 'Body');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText(/please choose an existing client/)).toBeInTheDocument();
    expect(path()).toBe(`/edittickets/${Z}`);
  });

  it('an unparsable id says so, requests nothing and goes back to the list after 5 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mockFetch(() => undefined);
    at('not-a-guid');
    expect(await screen.findByText('Unrecognized Guid format.')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('Ticket/edit/'))).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(path()).toBe('/tickets');
  });
});

describe('BackendPersonTokensAccess', () => {
  const people = [{ id: A, name: 'Staff One', email: 's1@x.test', isAdmin: false }, { id: B, name: 'Boss', email: 'boss@x.test', isAdmin: true }];
  const tokens = (backendPersonId: string) => [
    { backendPersonId, personId: A, personTokenId: T1, clientName: 'Alpha Co', clientEmail: 'a@c.test', region: 'USA', merchantName: 'Alpha Shop', sellerPartnerId: 'P1', isInError: false },
    { backendPersonId, personId: B, personTokenId: T2, clientName: 'Beta Co', clientEmail: 'b@c.test', region: 'GBR', merchantName: 'Beta Shop', sellerPartnerId: 'P2', isInError: false },
  ];
  const handler = (extra: (c: Call) => { status?: number; body?: unknown } | undefined = () => undefined) => (c: Call) => {
    if (c.url === 'Person/backend/persons') return { body: people };
    if (c.url.startsWith('Person/client/token')) return { body: tokens(A) };
    if (c.url.startsWith('Authentication/token/access')) return { body: [{ id: 'g1', backendPersonId: A, personTokenId: T1, personId: A, permissionGranted: true }] };
    return extra(c);
  };

  it('is for IsAdmin only', async () => {
    const calls = mockFetch(handler());
    renderAt(<BackendPersonTokensAccess />, '/backendpersontokensaccess', { ...SIGNED_IN, isAdmin: false });
    expect(await screen.findByText('Only an administrator can configure access.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('merges every token with the saved grants (granted ones ticked) for the first person, and saves ALL rows', async () => {
    const calls = mockFetch(handler((c) => (c.url === 'Authentication/token/save/access' ? { body: '' } : undefined)));
    renderAt(<BackendPersonTokensAccess />, '/backendpersontokensaccess', SIGNED_IN);
    expect(await screen.findByText('Alpha Shop')).toBeInTheDocument();
    expect(screen.getByText('Beta Shop')).toBeInTheDocument();
    expect(screen.getByLabelText('Grant Alpha Co Alpha Shop')).toBeChecked();
    expect(screen.getByLabelText('Grant Beta Co Beta Shop')).not.toBeChecked();
    expect(screen.getAllByText('Region').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByLabelText('Grant Beta Co Beta Shop'));
    await userEvent.click(screen.getByRole('button', { name: 'Save Configuration' }));
    expect(await screen.findByText('Configuration saved.')).toBeInTheDocument();
    const body = calls.find((c) => c.url === 'Authentication/token/save/access')!.body as { personTokenId: string; permissionGranted: boolean; backendPersonId: string }[];
    expect(body.map((r) => [r.personTokenId, r.permissionGranted, r.backendPersonId])).toEqual([[T1, true, A], [T2, true, A]]);
  });

  it('an administrator account shows the "has access to all modules" note and no grid', async () => {
    mockFetch(handler());
    renderAt(<BackendPersonTokensAccess />, '/backendpersontokensaccess', SIGNED_IN);
    await screen.findByText('Alpha Shop');
    await pickValue('Person', B);
    expect(await screen.findByText('This user is an Administrator and has access to all modules.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Configuration' })).not.toBeInTheDocument();
  });

  it('no back-office users at all no longer crashes; a refused save says why', async () => {
    mockFetch((c) => (c.url === 'Person/backend/persons' ? { body: [] } : undefined));
    renderAt(<BackendPersonTokensAccess />, '/backendpersontokensaccess', SIGNED_IN);
    expect(await screen.findByText('Access Configuration')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Configuration' })).toBeInTheDocument();
  });

  it('a refused save shows a message and no "saved" note', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(handler((c) => (c.url === 'Authentication/token/save/access' ? { status: 403 } : undefined)));
    renderAt(<BackendPersonTokensAccess />, '/backendpersontokensaccess', SIGNED_IN);
    await screen.findByText('Alpha Shop');
    await userEvent.click(screen.getByRole('button', { name: 'Save Configuration' }));
    expect(await screen.findByText(/Saving the configuration failed/)).toBeInTheDocument();
    expect(screen.queryByText('Configuration saved.')).not.toBeInTheDocument();
    void TK; void TK2;
  });
});

describe('Profile', () => {
  const profile = { id: A, name: 'Ada Admin', email: 'ada@admin.test', isAdmin: true };

  it('loads the profile; saving posts name + e-mail, says so, and updates the name in the header', async () => {
    const calls = mockFetch((c) => (c.url === 'Authentication/get/profile' ? { body: profile } : c.url === 'Authentication/update/profile' ? { body: '' } : undefined));
    renderAt(<Profile />, '/profile', SIGNED_IN);
    const name = await screen.findByDisplayValue('Ada Admin');
    await userEvent.clear(name);
    await userEvent.type(name, 'Ada Lovelace');
    await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
    expect(await screen.findByText('Profile updated successfully.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === 'Authentication/update/profile')).toMatchObject({ method: 'POST', body: { name: 'Ada Lovelace', email: 'ada@admin.test' } });
    expect(JSON.parse(screen.getByTestId('session').textContent!).n).toBe('Ada Lovelace');
  });

  it('validates name and e-mail', async () => {
    const calls = mockFetch((c) => (c.url === 'Authentication/get/profile' ? { body: profile } : undefined));
    renderAt(<Profile />, '/profile', SIGNED_IN);
    const name = await screen.findByDisplayValue('Ada Admin');
    await userEvent.clear(name);
    await userEvent.clear(screen.getByDisplayValue('ada@admin.test'));
    await userEvent.type(screen.getByPlaceholderText('Email'), 'bad');
    await userEvent.click(screen.getByRole('button', { name: 'Update Profile' }));
    expect(await screen.findByText('Name is required.')).toBeInTheDocument();
    expect(screen.getByText('Invalid email format.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Authentication/update/profile')).toBe(false);
  });

  it('change password: the current password is checked with a POST body (not the URL), the rule is enforced, success clears the fields', async () => {
    const calls = mockFetch((c) => {
      if (c.url === 'Authentication/get/profile') return { body: profile };
      if (c.url === 'Authentication/password/correct') return { body: { result: (c.body as { password: string }).password === 'Adm1n!pass' } };
      if (c.url === 'Authentication/change/password') return { body: { result: true } };
      return undefined;
    });
    renderAt(<Profile />, '/profile', SIGNED_IN);
    await screen.findByDisplayValue('Ada Admin');
    await userEvent.type(screen.getByLabelText('Current Password'), 'wrong');
    await userEvent.type(screen.getByLabelText('New Password'), 'weak');
    await userEvent.type(screen.getByLabelText('Confirm Password'), 'other');
    await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText('Incorrect Current Password.')).toBeInTheDocument();
    expect(screen.getByText('1 uppercase, 1 lowercase, 1 special char, at least 8 chars.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match!')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'Authentication/change/password')).toBe(false);
    expect(calls.find((c) => c.url === 'Authentication/password/correct')).toMatchObject({ method: 'POST', body: { password: 'wrong' } });

    await userEvent.clear(screen.getByLabelText('Current Password')); await userEvent.type(screen.getByLabelText('Current Password'), 'Adm1n!pass');
    await userEvent.clear(screen.getByLabelText('New Password')); await userEvent.type(screen.getByLabelText('New Password'), 'New!passw0rd');
    await userEvent.clear(screen.getByLabelText('Confirm Password')); await userEvent.type(screen.getByLabelText('Confirm Password'), 'New!passw0rd');
    await userEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText('Password successfully changed.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === 'Authentication/change/password')).toMatchObject({ method: 'POST', body: { existingPassword: 'Adm1n!pass', newPassword: 'New!passw0rd', confirmPassword: 'New!passw0rd' } });
    expect(screen.getByLabelText('Current Password')).toHaveValue('');
  });
});
