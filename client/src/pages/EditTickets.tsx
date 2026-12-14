import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useSession } from '../state/session';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { ChatSkeleton } from '../ui/skeletons';
import { ErrorBanner } from '../components/ErrorBanner';
import { EmptyState } from '../ui/EmptyState';
import { Field } from '../ui/Field';
import { FileDrop } from '../ui/FileDrop';
import { PageHeader } from '../ui/PageHeader';
import { TicketChip } from '../ui/Chip';
import { bytesToBase64, readFileBytes } from '../lib/base64';
import { formatDate } from '../lib/format';
import { tryParseGuid, ZERO_GUID } from '../lib/guid';
import { errorText } from '../lib/errors';
import type { CreateNewTicketViewModel, EditTicketViewModel, UpdateTicketViewModel } from '../types/wire';

const newEditTicket = (): EditTicketViewModel => ({ ticketId: ZERO_GUID, readableTicketId: 0, ticketSubject: '', status: '', ticketDetails: [] });
/** new UpdateTicketViewModel(): Conversation "", AttachmentData empty (base64 ""), IsClosed false, PersonId Guid.Empty, FileName "" */
const newUpdateTicket = (): UpdateTicketViewModel => ({ ticketId: ZERO_GUID, conversation: '', attachmentData: '', isClosed: false, personId: ZERO_GUID, fileName: '' });
/** new CreateNewTicketViewModel(): PersonId / BackendPersonId null, TicketSubject "", TicketConversation null, Attachment empty, FileName "" */
const newCreateTicket = (): CreateNewTicketViewModel => ({ personId: null, backendPersonId: null, ticketSubject: '', ticketConversation: null, attachment: '', fileName: '' });

/** EditTickets.razor (/edittickets/:ticketId): Guid.Empty = the "Create New Ticket" form, otherwise the conversation of the ticket with a reply form. */
export default function EditTickets() {
  const { ticketId } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const ok = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  // OnInitializedAsync: Guid.Parse(ticketId ?? ""); on failure the message is shown, and after 5 s the page goes back to /tickets
  const [parsed] = useState<{ id: string; error: string }>(() => {
    const g = tryParseGuid(ticketId ?? '');
    return g === null ? { id: ZERO_GUID, error: 'Unrecognized Guid format.' } : { id: g, error: '' };
  });
  const parsedTicketId = parsed.id;
  const isCreate = parsedTicketId === ZERO_GUID;

  const [isLoading, setIsLoading] = useState(ok && !isCreate); // an existing ticket loads at once: the first paint is already the placeholder
  const [errorMessage, setErrorMessage] = useState(parsed.error);
  const [display, setDisplay] = useState<EditTicketViewModel>(newEditTicket);
  const [update, setUpdate] = useState<UpdateTicketViewModel>(newUpdateTicket);
  const [newTicket, setNewTicket] = useState<CreateNewTicketViewModel>(newCreateTicket);
  const [attachmentFileName, setAttachmentFileName] = useState('');
  const [fileShow, setFileShow] = useState(true);
  const [attachmentUpdateFileName, setAttachmentUpdateFileName] = useState('');
  const [fileUpdateShow, setFileUpdateShow] = useState(true);
  const [subjectStatus, setSubjectStatus] = useState<'none' | 'success' | 'error'>('none');
  const subjectAtFocus = useRef('');

  /** GET the ticket; a failure shows the message (and the spinner stops). Returns false on a failure. */
  const loadDisplayAgain = async (): Promise<boolean> => {
    setIsLoading(true);
    try {
      setDisplay((await api.get<EditTicketViewModel>(`Ticket/edit/ticket/${parsedTicketId}`)) ?? newEditTicket());
      return true;
    } catch (e) {
      setErrorMessage(errorText(e, 'Loading the ticket'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (parsed.error !== '') timer = setTimeout(() => navigate('/tickets'), 5000);
    // a new ticket (Guid.Empty, also after a failed Guid.Parse) has nothing to load; nothing is requested when logged out
    if (ok && !isCreate) void loadDisplayAgain();
    return () => { if (timer !== undefined) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** "Remove": drops the data AND the file name of the attachment. */
  const removeUpdateAttachment = () => {
    setUpdate((u) => ({ ...u, attachmentData: '', fileName: '' }));
    setAttachmentUpdateFileName('');
    setFileUpdateShow(true);
  };

  const onUpdateTicketFileUpload = async (files: FileList | null) => {
    try {
      setIsLoading(true);
      if (files && files.length === 1) {
        const file = files[0]!;
        setAttachmentUpdateFileName(file.name);
        setFileUpdateShow(false);
        const data = bytesToBase64(await readFileBytes(file));
        setUpdate((u) => ({ ...u, fileName: file.name, attachmentData: data }));
      }
    } catch (exc) {
      setErrorMessage(errorText(exc, 'Reading the file'));
    } finally {
      setIsLoading(false);
    }
  };

  const removeNewAttachment = () => {
    setNewTicket((t) => ({ ...t, attachment: '', fileName: '' }));
    setAttachmentFileName('');
    setFileShow(true);
  };

  const onTicketFileUpload = async (files: FileList | null) => {
    try {
      setIsLoading(true);
      if (files && files.length === 1) {
        const file = files[0]!;
        setAttachmentFileName(file.name);
        setFileShow(false);
        const data = bytesToBase64(await readFileBytes(file));
        setNewTicket((t) => ({ ...t, fileName: file.name, attachment: data }));
      }
    } catch (exc) {
      setErrorMessage(errorText(exc, 'Reading the file'));
    } finally {
      setIsLoading(false);
    }
  };

  const isBlank = (s: string | null | undefined) => s === null || s === undefined || s.trim() === '';

  const onCreateTicket = async () => {
    setErrorMessage(''); // a retry starts without the previous message
    try {
      setIsLoading(true);
      if (isBlank(newTicket.ticketSubject)) {
        setErrorMessage('Subject is required.');
        setIsLoading(false);
        return;
      }
      if (isBlank(newTicket.ticketConversation)) {
        setErrorMessage('Message is required.');
        setIsLoading(false);
        return;
      }
      const result = await api.send('POST', 'Ticket/create/new', newTicket);
      if (result.ok) {
        navigate('/tickets');
      } else {
        setErrorMessage('Error creating ticket.');
      }
      setIsLoading(false);
    } catch (exc) {
      setErrorMessage(errorText(exc, 'Creating the ticket'));
      setIsLoading(false);
    }
  };

  const onUpdateTicket = async () => {
    setErrorMessage(''); // a retry starts without the previous message
    try {
      setIsLoading(true);
      if (isBlank(update.conversation)) {
        setErrorMessage('Message is required.');
        setIsLoading(false);
        return;
      }
      const body = { ...update, ticketId: parsedTicketId };
      setUpdate(body);
      const result = await api.send('POST', 'Ticket/update', body);
      if (result.ok) {
        if (!(await loadDisplayAgain())) return;
        setUpdate(newUpdateTicket());
        setAttachmentUpdateFileName('');
        setFileUpdateShow(true);
      } else {
        setErrorMessage('Error updating ticket.');
      }
      setIsLoading(false);
    } catch (exc) {
      setErrorMessage(errorText(exc, 'Updating the ticket'));
      setIsLoading(false);
    }
  };

  if (!ok) return <LogOff />;

  /** Validation Validator=ValidateSubject: runs when the value was changed (the change event of the text box) */
  const validateSubject = (value: string) => setSubjectStatus(isBlank(value) ? 'error' : 'success');

  const attachmentLink = (d: EditTicketViewModel['ticketDetails'][number]) => (
    <a className="btn btn-sm mt-2" href={api.url(`Ticket/download/attachment/${d.ticketDetailsId}`)}>
      <i className="fa fa-paperclip" aria-hidden="true" /> {d.fileName === null || d.fileName === '' ? 'Attachment' : d.fileName}{' '}
    </a>
  );
  const backLink = <Link to="/tickets" className="btn btn-secondary" aria-label="Back to tickets"><i className="fa fa-arrow-left" aria-hidden="true" /></Link>;

  return (
    <>
      {isCreate ? (
        <>
          <PageHeader title="Create New Ticket" subtitle="Tell us what you need help with." actions={backLink} />
          <ErrorBanner message={errorMessage} />
          <TopProgress active={isLoading} />
          <div className="ui-card ui-card-pad" style={{ maxWidth: 760 }}>
            <Field label="Subject" htmlFor="ticket-subject" error={subjectStatus === 'error' ? 'Subject is required.' : undefined}>
              <input type="text" id="ticket-subject" autoFocus placeholder="What is this about?"
                className={`form-control${subjectStatus === 'success' ? ' is-valid' : subjectStatus === 'error' ? ' is-invalid' : ''}`}
                value={newTicket.ticketSubject ?? ''}
                onFocus={(e) => { subjectAtFocus.current = e.target.value; }}
                onChange={(e) => { const v = e.target.value; setNewTicket((t) => ({ ...t, ticketSubject: v })); }}
                onBlur={(e) => { if (e.target.value !== subjectAtFocus.current) validateSubject(e.target.value); }} />
            </Field>
            <Field label="Message" htmlFor="ticket-message">
              <textarea id="ticket-message" rows={5} className="form-control" placeholder="Describe the question or the problem…" value={newTicket.ticketConversation ?? ''}
                onChange={(e) => { const v = e.target.value; setNewTicket((t) => ({ ...t, ticketConversation: v })); }} />
            </Field>
            <div className="ui-fieldrow">
              <span className="ui-label">Attachment</span>
              <FileDrop label="Attachment" accept=" .jpeg,.jpg,.png,.pdf,.txt,.zip" hint=".jpeg, .jpg, .png, .pdf, .txt, .zip only" chosen={fileShow ? '' : attachmentFileName}
                onFiles={(f) => { void onTicketFileUpload(f); }} onRemove={removeNewAttachment} />
            </div>
            <div className="d-flex justify-content-end" style={{ gap: 10 }}>
              <Link to="/tickets" className="btn btn-secondary">Back</Link>
              <button type="button" className="btn btn-primary" onClick={() => { void onCreateTicket(); }}>Submit</button>
            </div>
          </div>
        </>
      ) : (
        <>
          <PageHeader title={display.ticketSubject || 'Ticket'} subtitle={display.readableTicketId ? `Ticket #${display.readableTicketId}` : undefined}
            actions={<>{display.status && <TicketChip status={display.status} />}{backLink}</>} />
          <ErrorBanner message={errorMessage} />
          <TopProgress active={isLoading} />
          <div className="ui-card ui-card-pad mb-3" style={{ maxWidth: 900 }}>
            <div className="ui-chat rf-feed" aria-busy={(isLoading && display.ticketDetails.length === 0) || undefined}>
              {isLoading && display.ticketDetails.length === 0 && <ChatSkeleton />}
              {display.ticketDetails.map((det) => (
                <div key={det.ticketDetailsId} className={`ui-bubble${det.isUser ? ' is-mine' : ''}`}>
                  <span className={`symbol-label rf-feed-avatar${det.isUser ? ' is-mine' : ''}`} aria-hidden="true">{(det.messageFrom ?? '?').trim().charAt(0).toUpperCase() || '?'}</span>
                  <div className="rf-feed-main">
                    <div className="ui-bubble-meta">{(det.messageFrom ?? '') + ' · ' + formatDate(det.messageTime, 'dd-MMM-yyyy HH:mm')}</div>
                    <div className="ui-bubble-text">{det.message}</div>
                  </div>
                  {det.isAttchment && attachmentLink(det)}
                </div>
              ))}
              {display.ticketDetails.length === 0 && !isLoading && <EmptyState icon="fa-comments" title="No messages yet" />}
            </div>
          </div>
          {display.status !== 'CLOSED' && (
            <div className="ui-card ui-card-pad" style={{ maxWidth: 900 }}>
              <h3 className="ui-card-title">Reply</h3>
              <Field label="Message" htmlFor="reply-message">
                <textarea id="reply-message" rows={4} className="form-control" placeholder="Write a reply…" value={update.conversation ?? ''}
                  onChange={(e) => { const v = e.target.value; setUpdate((u) => ({ ...u, conversation: v })); }} />
              </Field>
              <div className="ui-fieldrow">
                <span className="ui-label">Attachment</span>
                <FileDrop label="Attachment" accept=".jpeg,.jpg,.png,.pdf,.txt,.zip" hint=".jpeg, .jpg, .png, .pdf, .txt, .zip only" chosen={fileUpdateShow ? '' : attachmentUpdateFileName}
                  onFiles={(f) => { void onUpdateTicketFileUpload(f); }} onRemove={removeUpdateAttachment} />
              </div>
              <div className="d-flex align-items-center justify-content-between flex-wrap" style={{ gap: 12 }}>
                <label className="d-flex align-items-center mb-0" style={{ gap: 10, cursor: 'pointer' }}>
                  <span className="ui-switch">
                    <input type="checkbox" checked={update.isClosed} onChange={(e) => { const v = e.target.checked; setUpdate((u) => ({ ...u, isClosed: v })); }} />
                    <span className="ui-switch-track" />
                  </span>
                  <span style={{ color: 'var(--text)', fontWeight: 600 }}>Close Ticket</span>
                </label>
                <div className="d-flex" style={{ gap: 10 }}>
                  <Link to="/tickets" className="btn btn-secondary">Back</Link>
                  <button type="button" className="btn btn-primary" onClick={() => { void onUpdateTicket(); }}>Update Ticket</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
