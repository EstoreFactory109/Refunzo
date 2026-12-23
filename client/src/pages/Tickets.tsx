import { useEffect, useState } from 'react';
import { SharedDateRangeField } from '../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../state/dateRange';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useSession } from '../state/session';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { DataGrid, type Column } from '../components/DataGrid';
import { useActiveNav } from '../components/AuthLayout';
import { formatDate } from '../lib/format';
import { ZERO_GUID } from '../lib/guid';
import { errorText, responseError } from '../lib/errors';
import { DEFAULT_QUERY, useServerGrid } from '../lib/useServerGrid';
import { ErrorBanner } from '../components/ErrorBanner';
import type { TicketGridViewModel } from '../types/wire';
import { highlightTone } from '../lib/highlight';
import { ActionMenu } from '../ui/ActionMenu';
import { TicketChip } from '../ui/Chip';
import { PageHeader } from '../ui/PageHeader';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';

/** Tickets.razor (/tickets): active and archived ticket grids with archive / make-active buttons and the row colour select. */
export default function Tickets() {
  useActiveNav('tickets');
  const session = useSession();
  const navigate = useNavigate();
  const ok = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  // `?tab=archived` (from the sidebar search) opens that tab, also when this page is already open
  const [params] = useSearchParams();
  const wantedTab = params.get('tab') === 'archived' ? 'archived' : params.get('tab') === 'active' ? 'active' : null;
  const [tab, setTab] = useState<'active' | 'archived'>(wantedTab ?? 'active');
  useEffect(() => { if (wantedTab) setTab(wantedTab); }, [wantedTab]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // both lists are asked for at once and the server pages them (a real-time table: read live, never cached); the first page is requested before either grid is on screen,
  // so the counts in the tab badges are known at once
  const { range } = useDateRange();
  const active = useServerGrid<TicketGridViewModel>({ path: 'Ticket/my/active', get: api.get, params: rangeParams(range), enabled: ok, what: 'Loading the tickets', initialQuery: DEFAULT_QUERY });
  const archived = useServerGrid<TicketGridViewModel>({ path: 'Ticket/my/archived', get: api.get, params: rangeParams(range), enabled: ok, what: 'Loading the tickets', initialQuery: DEFAULT_QUERY });
  const reloadBoth = () => { active.reload(); archived.reload(); };

  const onEditClicked = (ticketId: string) => navigate('/edittickets/' + ticketId);

  /** Archive / Make Active: a refused or failed call shows a message; the lists are reloaded either way. */
  const moveTicket = async (path: string, what: string) => {
    setError('');
    setBusy(true);
    let failure = '';
    try {
      await api.post<boolean>(path, {});
    } catch (e) {
      failure = errorText(e, what);
    } finally {
      setBusy(false);
    }
    reloadBoth();
    if (failure !== '') setError(failure);
  };
  const onArchiveClicked = (ticketId: string) => moveTicket(`Ticket/make/archived/${ticketId}`, 'Archiving the ticket');
  const onUnArchiveClicked = (ticketId: string) => moveTicket(`Ticket/make/active/${ticketId}`, 'Making the ticket active');

  /** The row is recoloured locally right away; the answer is checked: on a failure the message is shown and the lists are reloaded from the server. A list sorted / filtered by colour is reloaded after the change, so rows move as they always did. */
  const onRowStylingUpdated = async (ticketId: string, color: number) => {
    setError('');
    const upd = (rows: TicketGridViewModel[]) => rows.map((r) => (r.ticketId === ticketId ? { ...r, highlightColor: color } : r));
    active.patchRows(upd);
    archived.patchRows(upd);
    let failure = '';
    try {
      const r = await api.send('POST', `Ticket/highlight/${ticketId}/${color}`, {});
      if (!r.ok) failure = responseError(r, 'Changing the colour');
    } catch (e) {
      failure = errorText(e, 'Changing the colour');
    }
    if (failure !== '') {
      reloadBoth();
      setError(failure);
      return;
    }
    for (const g of [active, archived]) if (g.query?.sort?.key === 'highlightColor' || (g.query?.filters['highlightColor'] ?? '').trim() !== '') g.reload();
  };

  if (!ok) return <LogOff />;

  const columns = (second: { caption: string; icon: string; onClick: (id: string) => Promise<void> }): Column<TicketGridViewModel>[] => [
    { key: 'readableTicketId', caption: 'Ticket Id', headerClass: 'grid-cell-class', render: (r) => String(r.readableTicketId) },
    { key: 'creationDate', caption: 'Created Date', render: (r) => formatDate(r.creationDate, 'dd-MMM-yyyy'), headerClass: 'grid-cell-class' },
    { key: 'ticketSubject', caption: 'Subject', headerClass: 'grid-cell-class', render: (r) => r.ticketSubject ?? '' },
    { key: 'status', caption: 'Status', headerClass: 'grid-cell-class', render: (r) => <TicketChip status={r.status} /> },
    {
      key: 'highlightColor', caption: 'Action', searchable: false, stickyRight: true,
      headerClass: 'grid-cell-class',
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu items={[
            { label: 'View/Update', icon: 'fa-folder-open', onSelect: () => onEditClicked(r.ticketId) },
            { label: second.caption, icon: second.icon, onSelect: () => { void second.onClick(r.ticketId); } },
            { kind: 'divider' },
            { kind: 'colours', value: r.highlightColor, onChange: (v) => { void onRowStylingUpdated(r.ticketId, v); } },
          ]} />
        </div>
      ),
    },
  ];

  const tone = (r: TicketGridViewModel) => highlightTone(r.highlightColor);
  /** the counts in the tabs are the whole lists (not narrowed by a grid's search / filters); unknown until the first answer */
  const count = (g: typeof active) => (g.data === null ? undefined : g.unfiltered);

  return (
    <>
      <PageHeader title="Tickets" subtitle="Questions and requests you have sent to our team."
        actions={<Link to={`/edittickets/${ZERO_GUID}`} className="btn btn-primary"><i className="fa fa-plus" aria-hidden="true" /> Create New Ticket</Link>} />
      <ErrorBanner message={error || active.error || archived.error} />
      <TopProgress active={active.loading || archived.loading || busy} />
      <div className="ui-card ui-toolbar"><SharedDateRangeField /></div>
      <SegmentedTabs idPrefix="tickets" ariaLabel="Ticket lists" value={tab} onChange={(k) => setTab(k as 'active' | 'archived')}
        tabs={[{ key: 'active', label: 'Active', count: count(active) }, { key: 'archived', label: 'Archived', count: count(archived) }]} />
      <TabPanel idPrefix="tickets" tab="active" value={tab}>
        <DataGrid columns={columns({ caption: 'Archive', icon: 'fa-archive', onClick: onArchiveClicked })} data={active.rows} rowKey={(r) => r.ticketId} rowTone={tone}
          loading={active.loading && active.data === null} server={{ total: active.total, page: active.page, onQuery: active.onQuery }} />
      </TabPanel>
      <TabPanel idPrefix="tickets" tab="archived" value={tab}>
        <DataGrid columns={columns({ caption: 'Make Active', icon: 'fa-undo', onClick: onUnArchiveClicked })} data={archived.rows} rowKey={(r) => r.ticketId} rowTone={tone}
          loading={archived.loading && archived.data === null} server={{ total: archived.total, page: archived.page, onQuery: archived.onQuery }} />
      </TabPanel>
    </>
  );
}
