import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import EditTickets from './EditTickets';
import type { EditTicketViewModel } from '../types/wire';

interface Call { method: string; url: string; body: Record<string, unknown> | undefined }
let calls: Call[];
let edit: EditTicketViewModel;
let postStatus: number;

const ZERO = '00000000-0000-0000-0000-000000000000';
const TID = '11111111-2222-3333-4444-555555555555';
const OK = { isUserLoggedIn: true, isUserAmazonConnected: true };

beforeEach(() => {
  calls = [];
  postStatus = 200;
  edit = {
    ticketId: TID, readableTicketId: 7, ticketSubject: 'Lost units', status: 'OPEN',
    ticketDetails: [
      { ticketDetailsId: 'aaaaaaaa-0000-0000-0000-000000000001', messageFrom: 'Ann', messageTime: '2026-03-04T09:05:00', message: 'Hello', isAttchment: true, isUser: true, attachment: null, fileName: 'proof.pdf' },
      { ticketDetailsId: 'aaaaaaaa-0000-0000-0000-000000000002', messageFrom: 'Support', messageTime: '2026-03-04T10:15:00', message: 'Hi Ann', isAttchment: true, isUser: false, attachment: null, fileName: '' },
    ],
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input).replace('/app/api/', '');
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('Ticket/edit/ticket/')) return new Response(JSON.stringify(url.endsWith(ZERO) ? { ...edit, ticketId: ZERO, ticketDetails: [] } : edit));
    if (init?.method === 'POST') return new Response(postStatus === 200 ? 'true' : '', { status: postStatus });
    return new Response('');
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function renderPage(id: string, initial: Record<string, unknown> = OK) {
  return render(
    <MemoryRouter initialEntries={['/edittickets/' + id]}>
      <SessionProvider initial={initial}>
        <Routes>
          <Route path="/" element={<div>login page</div>} />
          <Route path="/tickets" element={<div>tickets page</div>} />
          <Route path="/edittickets/:ticketId" element={<EditTickets />} />
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}
const posts = () => calls.filter((c) => c.method === 'POST');

describe('EditTickets', () => {
  it('redirects to / when not logged in', async () => {
    renderPage(TID, { isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  describe('create (Guid.Empty)', () => {
    it('shows the create form without requesting anything', async () => {
      renderPage(ZERO);
      expect(await screen.findByText('Create New Ticket')).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toHaveLength(0);
    });

    it('clears the previous error message on a retry', async () => {
      postStatus = 500;
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), 'm');
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('Error creating ticket.')).toBeInTheDocument();
      postStatus = 200;
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('tickets page')).toBeInTheDocument();
    });

    it('requires a subject, then a message, without posting', async () => {
      renderPage(ZERO);
      await userEvent.click(await screen.findByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('Subject is required.')).toBeInTheDocument();
      await userEvent.type(screen.getByLabelText('Subject'), 'Help');
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('Message is required.')).toBeInTheDocument();
      expect(posts()).toHaveLength(0);
    });

    it('treats a whitespace-only message as missing', async () => {
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), '   ');
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('Message is required.')).toBeInTheDocument();
    });

    it('shows the inline validation error once the subject was changed to blank', async () => {
      renderPage(ZERO);
      const subject = await screen.findByLabelText('Subject');
      await userEvent.type(subject, 'x');
      await userEvent.tab();
      expect(subject).toHaveClass('is-valid');
      await userEvent.clear(subject);
      await userEvent.tab();
      expect(subject).toHaveClass('is-invalid');
      expect(screen.getByRole('alert')).toHaveTextContent('Subject is required.');
    });

    it('posts the new ticket (default empty attachment) and goes to /tickets', async () => {
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), 'Please check');
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('tickets page')).toBeInTheDocument();
      expect(posts()).toEqual([{ method: 'POST', url: 'Ticket/create/new', body: {
        personId: null, backendPersonId: null, ticketSubject: 'Help', ticketConversation: 'Please check', attachment: '', fileName: '',
      } }]);
    });

    it('sends an attached file as base64 with its name', async () => {
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), 'm');
      const input = screen.getByLabelText('Attachment') as HTMLInputElement;
      expect(input).toHaveAttribute('accept', ' .jpeg,.jpg,.png,.pdf,.txt,.zip');
      await userEvent.upload(input, new File(['hello'], 'a.txt', { type: 'text/plain' }));
      expect(await screen.findByText('a.txt')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]!.body).toMatchObject({ attachment: 'aGVsbG8=', fileName: 'a.txt' });
    });

    it('Remove drops the data and the file name', async () => {
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), 'm');
      await userEvent.upload(screen.getByLabelText('Attachment'), new File(['hello'], 'a.txt', { type: 'text/plain' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      expect(screen.queryByText('a.txt')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]!.body).toMatchObject({ attachment: '', fileName: '' });
    });

    it('shows "Error creating ticket." on a failed answer and stays on the page', async () => {
      postStatus = 500;
      renderPage(ZERO);
      await userEvent.type(await screen.findByLabelText('Subject'), 'Help');
      await userEvent.type(screen.getByLabelText('Message'), 'm');
      await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText('Error creating ticket.')).toBeInTheDocument();
      expect(screen.queryByText('tickets page')).not.toBeInTheDocument();
    });
  });

  describe('invalid id', () => {
    it('shows the Guid.Parse message in the create form and goes to /tickets after 5 seconds', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      renderPage('not-a-guid');
      expect(await screen.findByText('Unrecognized Guid format.')).toBeInTheDocument();
      expect(screen.getByText('Create New Ticket')).toBeInTheDocument();
      expect(screen.queryByText('tickets page')).not.toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(await screen.findByText('tickets page')).toBeInTheDocument();
    });
  });

  describe('existing ticket', () => {
    it('shows the subject and the conversation with attachment links', async () => {
      renderPage(TID);
      expect(await screen.findByText('Hello')).toBeInTheDocument();
      expect(calls[0]).toMatchObject({ method: 'GET', url: `Ticket/edit/ticket/${TID}` });
      expect(screen.getByText('Lost units')).toBeInTheDocument();
      expect(screen.getByText('Ann · 04-Mar-2026 09:05')).toBeInTheDocument();
      expect(screen.getByText('Support · 04-Mar-2026 10:15')).toBeInTheDocument();
      const named = screen.getByRole('link', { name: 'proof.pdf' });
      expect(named).toHaveAttribute('href', '/app/api/Ticket/download/attachment/aaaaaaaa-0000-0000-0000-000000000001');
      expect(screen.getByRole('link', { name: 'Attachment' })).toHaveAttribute('href', '/app/api/Ticket/download/attachment/aaaaaaaa-0000-0000-0000-000000000002');
      expect(named.closest('.ui-bubble')).toHaveClass('is-mine'); // the customer's own message (isUser) sits on the right
    });

    it('requires a message to update, and says so', async () => {
      renderPage(TID);
      await userEvent.click(await screen.findByRole('button', { name: 'Update Ticket' }));
      expect(await screen.findByText('Message is required.')).toBeInTheDocument();
      expect(posts()).toHaveLength(0);
    });

    it('Remove in the reply form drops the data and the file name', async () => {
      renderPage(TID);
      await userEvent.type(await screen.findByLabelText('Message'), 'Thanks');
      await userEvent.upload(screen.getByLabelText('Attachment'), new File(['hello'], 'b.zip'));
      await screen.findByText('b.zip');
      await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
      expect(screen.queryByText('b.zip')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Update Ticket' }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]!.body).toMatchObject({ attachmentData: '', fileName: '' });
    });

    it('shows a load failure instead of a spinner that never stops', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
      renderPage(TID);
      expect(await screen.findByRole('alert')).toHaveTextContent('Loading the ticket failed: the item was not found.');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('posts the reply with ticket id, person Guid.Empty and the close flag, reloads and clears the form', async () => {
      renderPage(TID);
      await userEvent.type(await screen.findByLabelText('Message'), 'Thanks');
      await userEvent.click(screen.getByLabelText('Close Ticket'));
      await userEvent.upload(screen.getByLabelText('Attachment'), new File(['hello'], 'b.zip'));
      await screen.findByText('b.zip');
      await userEvent.click(screen.getByRole('button', { name: 'Update Ticket' }));
      await waitFor(() => expect(calls.filter((c) => c.url.startsWith('Ticket/edit/ticket/'))).toHaveLength(2));
      expect(posts()).toEqual([{ method: 'POST', url: 'Ticket/update', body: {
        ticketId: TID, conversation: 'Thanks', attachmentData: 'aGVsbG8=', isClosed: true, personId: ZERO, fileName: 'b.zip',
      } }]);
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''));
      expect(screen.getByLabelText('Close Ticket')).not.toBeChecked();
    });

    it('hides the reply form when the ticket is CLOSED', async () => {
      edit.status = 'CLOSED';
      renderPage(TID);
      await screen.findByText('Hello');
      expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Update Ticket' })).not.toBeInTheDocument();
    });

    it('does not reload when the update fails', async () => {
      postStatus = 500;
      renderPage(TID);
      await userEvent.type(await screen.findByLabelText('Message'), 'Thanks');
      fireEvent.click(screen.getByRole('button', { name: 'Update Ticket' }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
      expect(calls.filter((c) => c.url.startsWith('Ticket/edit/ticket/'))).toHaveLength(1);
      expect(screen.getByLabelText('Message')).toHaveValue('Thanks');
      expect(screen.getByRole('alert')).toHaveTextContent('Error updating ticket.');
      // a retry clears the message first
      postStatus = 200;
      fireEvent.click(screen.getByRole('button', { name: 'Update Ticket' }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''));
    });
  });
});
