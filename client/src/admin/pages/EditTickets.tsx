import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { adminApi as api } from '../api';
import { TopProgress } from '../../ui/TopProgress';
import { ChatSkeleton } from '../../ui/skeletons';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FileDrop } from '../../ui/FileDrop';
import { PageHeader } from '../../ui/PageHeader';
import { SearchableSelect } from '../../ui/SearchableSelect';
import { Chip } from '../../ui/Chip';
import { useAdminNav } from '../AdminLayout';
import { bytesToBase64, readFileBytes } from '../../lib/base64';
import { formatDate } from '../../lib/format';
import { tryParseGuid, ZERO_GUID } from '../../lib/guid';
import { errorText } from '../../lib/errors';
import type { AdminCreateNewTicketViewModel as CreateNewTicketViewModel, AdminEditTicketViewModel as EditTicketViewModel, AdminListOfClientsViewModel, AdminUpdateTicketViewModel as UpdateTicketViewModel } from '../types/wire';

const newEditTicket = (): EditTicketViewModel => ({ ticketId: ZERO_GUID, readableTicketId: 0, ticketSubject: '', status: '', ticketDetails: [] });
/** new UpdateTicketViewModel(): Conversation "", AttachmentData empty (base64 ""), IsClosed false, BackendPersonId Guid.Empty (the server uses the signed-in admin), FileName "" */
const newUpdateTicket = (): UpdateTicketViewModel => ({ ticketId: ZERO_GUID, conversation: '', attachmentData: '', isClosed: false, backendPersonId: ZERO_GUID, fileName: '' });
/** new CreateNewTicketViewModel(): PersonId / BackendPersonId null, TicketSubject "", TicketConversation null, Attachment empty, FileName "" */
const newCreateTicket = (): CreateNewTicketViewModel => ({ personId: null, backendPersonId: null, ticketSubject: '', ticketConversation: null, attachment: '', fileName: '' });

/**
 * EditTickets.razor (/edittickets/:ticketId) of the back office: Guid.Empty = the "Create New Ticket" form (the admin picks the client), otherwise the conversation of the
 * ticket with a reply form (optionally closing it).
 */
export default function EditTickets() {
  const { ticketId } = useParams();
  useAdminNav('queries');
  const navigate = useNavigate();

  // OnInitializedAsync: Guid.Parse(ticketId ?? ""); on failure the message is shown, and after 5 s the page goes back to /tickets
  const [parsed] = useState<{ id: string; error: string }>(() => {
    const g = tryParseGuid(ticketId ?? '');
    return g === null ? { id: ZERO_GUID, error: 'Unrecognized Guid format.' } : { id: g, error: '' };
  });
  const parsedTicketId = parsed.id;
  const isCreate = parsedTicketId === ZERO_GUID;

  const [isLoading, setIsLoading] = useState(!isCreate); // an existing ticket loads at once: the first paint is already the placeholder
  const [errorMessage, setErrorMessage] = useState(parsed.error);
  const [display, setDisplay] = useState<EditTicketViewModel>(newEditTicket);
  const [update, setUpdate] = useState<UpdateTicketViewModel>(newUpdateTicket);
  const [newTicket, setNewTicket] = useState<CreateNewTicketViewModel>(newCreateTicket);
  const [attachmentFileName, setAttachmentFileName] = useState('');
  const [fileShow, setFileShow] = useState(true);
  const [attachmentUpdateFileName, setAttachmentUpdateFileName] = useState('');
  const [fileUpdateShow, setFileUpdateShow] = useState(true);
  const [clients, setClients] = useState<AdminListOfClientsViewModel[]>([]);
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
    if (!isCreate) void loadDisplayAgain();
    else void api.get<AdminListOfClientsViewModel[]>('Person/clients').then((c) => setClients(c ?? [])).catch((e: unknown) => { console.error(e); setErrorMessage(errorText(e, 'Loading the clients')); });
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
      if (newTicket.personId === null || newTicket.personId === ZERO_GUID) {
        setErrorMessage('Please choose a client.');
        setIsLoading(false);
        return;
      }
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
        setErrorMessage(result.status === 400 ? 'Error creating ticket: please choose an existing client.' : 'Error creating ticket.');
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

  /** Validation Validator=ValidateSubject: runs when the value was changed (the change event of the text box) */
  const validateSubject = (value: string) => setSubjectStatus(isBlank(value) ? 'error' : 'success');

  const attachmentLink = (d: EditTicketViewModel['ticketDetails'][number]) => (
    <a className="btn btn-sm mt-2" href={api.url(`Ticket/download/attachment/${d.ticketDetailsId}`)}>
      <i className="fa fa-paperclip" aria-hidden="true" /> {d.fileName === null || d.fileName === '' ? 'Attachment' : d.fileName}{' '}
    </a>
  );

  /** the attachment picker: the shared click-or-drop area, or the chosen file name with Remove */
  const attachmentPicker = (accept: string, chosen: string, show: boolean, onFiles: (f: FileList | null) => void, onRemove: () => void) => (
    <div className="ui-fieldrow">
      <span className="ui-label">Attachment</span>
      <FileDrop label="Attachment" accept={accept} hint=".jpeg, .jpg, .png, .pdf, .txt, .zip only" chosen={show ? '' : chosen} onFiles={onFiles} onRemove={onRemove} />
    </div>
  );

  const backLink = <Link to="/tickets" className="btn btn-secondary" aria-label="Back to tickets"><i className="fa fa-arrow-left" aria-hidden="true" /></Link>;
  const field = (label: string, control: ReactNode) => <div className="mb-3"><label className="ui-label d-block" style={{ fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--faint)' }}>{label}</label>{control}</div>;

  return (
    <>
      {isCreate ? (
        <>
          <PageHeader title="Create New Ticket" subtitle="Open a support ticket on behalf of a client." actions={backLink} />
          <ErrorBanner message={errorMessage} />
          <TopProgress active={isLoading} />
          <div className="ui-card ui-card-pad" style={{ maxWidth: 760 }}>
            {field('Client', (
              <SearchableSelect ariaLabel="Client" placeholder="Select a client" searchPlaceholder="Search clients…" value={newTicket.personId ?? ''}
                onChange={(v) => setNewTicket((t) => ({ ...t, personId: v === '' ? null : v }))}
                options={clients.filter((c) => c.personId !== ZERO_GUID).map((c) => ({ value: c.personId, label: c.clientName ?? '' }))} />
            ))}
            {field('Subject', (
              <>
                <input type="text" id="ticket-subject" aria-label="Subject" autoFocus placeholder="What is this about?"
                  className={`form-control${subjectStatus === 'success' ? ' is-valid' : subjectStatus === 'error' ? ' is-invalid' : ''}`}
                  value={newTicket.ticketSubject ?? ''}
                  onFocus={(e) => { subjectAtFocus.current = e.target.value; }}
                  onChange={(e) => { const v = e.target.value; setNewTicket((t) => ({ ...t, ticketSubject: v })); }}
                  onBlur={(e) => { if (e.target.value !== subjectAtFocus.current) validateSubject(e.target.value); }} />
                {subjectStatus === 'error' && <div className="invalid-feedback">Subject is required.</div>}
              </>
            ))}
            {field('Message', (
              <textarea rows={5} aria-label="Message" className="form-control" placeholder="Write the message the client will see…" value={newTicket.ticketConversation ?? ''}
                onChange={(e) => { const v = e.target.value; setNewTicket((t) => ({ ...t, ticketConversation: v })); }} />
            ))}
            {attachmentPicker(' .jpeg,.jpg,.png,.pdf,.txt,.zip', attachmentFileName, fileShow, (f) => { void onTicketFileUpload(f); }, removeNewAttachment)}
            <div className="d-flex justify-content-end" style={{ gap: 10 }}>
              <Link to="/tickets" className="btn btn-secondary">Back</Link>
              <button type="button" className="btn btn-primary" onClick={() => { void onCreateTicket(); }}>Submit</button>
            </div>
          </div>
        </>
      ) : (
        <>
          <PageHeader title={display.ticketSubject || 'Ticket'} subtitle={display.readableTicketId ? `Ticket #${display.readableTicketId}` : undefined}
            actions={<>{display.status && <Chip tone={display.status === 'CLOSED' ? 'green' : display.status === 'NEW' ? 'blue' : 'amber'}>{display.status}</Chip>}{backLink}</>} />
          <ErrorBanner message={errorMessage} />
          <TopProgress active={isLoading} />
          <div className="ui-card ui-card-pad mb-3" style={{ maxWidth: 900 }}>
            <div className="ui-chat rf-feed" aria-busy={(isLoading && display.ticketDetails.length === 0) || undefined}>
              {isLoading && display.ticketDetails.length === 0 && <ChatSkeleton />}
              {display.ticketDetails.map((det) => (
                <div key={det.ticketDetailsId} className={`ui-bubble${det.isUser ? '' : ' is-mine'}`}>
                  <span className={`symbol-label rf-feed-avatar${!det.isUser ? ' is-mine' : ''}`} aria-hidden="true">{(det.messageFrom ?? '?').trim().charAt(0).toUpperCase() || '?'}</span>
                  <div className="rf-feed-main">
                    <div className="ui-bubble-meta">{(det.messageFrom ?? '') + ' · ' + formatDate(det.messageTime, 'dd-MMM-yyyy HH:mm')}</div>
                    <div className="ui-bubble-text">{det.message}</div>
                  </div>
                  {det.isAttchment && attachmentLink(det)}
                </div>
              ))}
              {display.ticketDetails.length === 0 && !isLoading && <div className="ui-empty"><i className="fa fa-comments" aria-hidden="true" /><strong>No messages yet</strong></div>}
            </div>
          </div>
          {display.status !== 'CLOSED' && (
            <div className="ui-card ui-card-pad" style={{ maxWidth: 900 }}>
              <h3 className="ui-card-title">Reply</h3>
              {field('Message', (
                <textarea rows={4} aria-label="Message" className="form-control" placeholder="Write a reply…" value={update.conversation ?? ''}
                  onChange={(e) => { const v = e.target.value; setUpdate((u) => ({ ...u, conversation: v })); }} />
              ))}
              {attachmentPicker('.jpeg,.jpg,.png,.pdf,.txt,.zip', attachmentUpdateFileName, fileUpdateShow, (f) => { void onUpdateTicketFileUpload(f); }, removeUpdateAttachment)}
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
                  <button type="button" className="btn btn-primary" onClick={() => { void onUpdateTicket(); }}>Update</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
