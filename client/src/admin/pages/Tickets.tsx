import { useState } from 'react';
import { SharedDateRangeField } from '../../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../../state/dateRange';
import { Link, useNavigate } from 'react-router-dom';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { TopProgress } from '../../ui/TopProgress';
import { errorText, responseError } from '../../lib/errors';
import { formatDate, str } from '../../lib/format';
import { get, send } from '../api';
import { DEFAULT_QUERY, useServerGrid } from '../../lib/useServerGrid';
import { useAdminNav } from '../AdminLayout';
import { ROW_COLORS } from '../lib';
import { ActionMenu } from '../../ui/ActionMenu';
import { PageHeader } from '../../ui/PageHeader';
import { TicketChip } from '../../ui/Chip';
import { ZERO_GUID } from '../state/session';
import type { AdminTicketGridViewModel } from '../types/wire';

const cell = { cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' };
const created = (r: AdminTicketGridViewModel) => formatDate(r.creationDate, 'dd-MMM-yyyy');

/**
 * Tickets.razor ("/tickets", menu "Customer Queries"): the tickets of the clients the user may see, Active and Archived, with View/Update, Archive / Make Active
 * and the row colour (the Blazor page had the colour select commented out; it is back, and a colour change sends no e-mail).
 */
export default function Tickets() {
  useAdminNav('queries');
  const navigate = useNavigate();
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // both lists are asked for at once and the server pages them (a real-time table: read live); the first page is requested before either grid is on screen, so the tab counts are known at once
  const { range } = useDateRange();
  const active = useServerGrid<AdminTicketGridViewModel>({ path: 'Ticket/my/active', get, params: rangeParams(range), what: 'Loading the tickets', initialQuery: DEFAULT_QUERY });
  const archived = useServerGrid<AdminTicketGridViewModel>({ path: 'Ticket/my/archived', get, params: rangeParams(range), what: 'Loading the tickets', initialQuery: DEFAULT_QUERY });
  const reloadBoth = () => Promise.all([active.reload(), archived.reload()]);

  /** Archive / Make Active: a refused call shows a message; the lists are reloaded either way. */
  const move = async (path: string, what: string) => {
    setError('');
    setBusy(true);
    let failure = '';
    try {
      const r = await send('POST', path);
      if (!r.ok) failure = responseError(r, what);
    } catch (e) {
      console.error(e);
      failure = errorText(e, what);
    }
    await reloadBoth();
    setBusy(false);
    if (failure) setError(failure);
  };

  /** The row is recoloured at once; a refused change shows a message and reloads the lists. A list sorted / filtered by colour is asked again after an accepted change. */
  const setColor = async (row: AdminTicketGridViewModel, color: number) => {
    const upd = (rows: AdminTicketGridViewModel[]) => rows.map((x) => (x.ticketId === row.ticketId ? { ...x, highlightColor: color } : x));
    active.patchRows(upd);
    archived.patchRows(upd);
    try {
      const r = await send('POST', `Ticket/highlight/${row.ticketId}/${color}`);
      if (!r.ok) { setError(responseError(r, 'Changing the colour')); void reloadBoth(); return; }
      for (const g of [active, archived]) if (g.query?.sort?.key === 'highlightColor' || (g.query?.filters['highlightColor'] ?? '').trim() !== '') void g.reload();
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Changing the colour'));
      void reloadBoth();
    }
  };

  const columns = (withClient: boolean, second: { caption: string; icon: string; path: (id: string) => string; what: string }): Column<AdminTicketGridViewModel>[] => [
    { key: 'readableTicketId', caption: 'Ticket Id', ...cell, render: (r) => str(r.readableTicketId) },
    ...(withClient ? [
      { key: 'personName', caption: 'Client Name', ...cell, render: (r: AdminTicketGridViewModel) => str(r.personName) },
      { key: 'creationDate', caption: 'Created Date', ...cell, render: (r: AdminTicketGridViewModel) => <span>{created(r)}</span> },
    ] : []),
    { key: 'ticketSubject', caption: 'Subject', ...cell, render: (r) => str(r.ticketSubject) },
    { key: 'status', caption: 'Status', ...cell, render: (r) => <TicketChip status={r.status} /> },
    {
      key: 'highlightColor', caption: 'Action', ...cell, stickyRight: true,
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu items={[
            { label: 'View/Update', icon: 'fa-folder-open', onSelect: () => navigate(`/edittickets/${r.ticketId}`) },
            { label: second.caption, icon: second.icon, onSelect: () => void move(second.path(r.ticketId), second.what) },
            { kind: 'divider' },
            { kind: 'colours', value: r.highlightColor, onChange: (v) => void setColor(r, v) },
          ]} />
        </div>
      ),
    },
  ];

  const tabBtn = (key: 'active' | 'archived', label: string, count: number | undefined) => (
    <button type="button" role="tab" aria-selected={tab === key} className={`ui-tab${tab === key ? ' is-on' : ''}`} onClick={() => setTab(key)}>
      {label}{count !== undefined && <span className="ui-tab-count">{count}</span>}
    </button>
  );

  return (
    <>
      <PageHeader title="Customer Queries" subtitle="Support tickets from the clients you manage."
        actions={<Link to={`/edittickets/${ZERO_GUID}`} className="btn btn-primary"><i className="fa fa-plus" aria-hidden="true" /> Create New Ticket</Link>} />
      <ErrorBanner message={error || active.error || archived.error} onClose={() => { setError(''); active.setError(''); archived.setError(''); }} />
      <TopProgress active={active.loading || archived.loading || busy} />
      {/* the tab counts are the whole lists (not narrowed by a grid's search / filters); unknown until the first answer */}
      <div className="ui-card ui-toolbar"><SharedDateRangeField /></div>
      <div className="ui-tabs" role="tablist" aria-label="Ticket lists">{tabBtn('active', 'Active', active.data === null ? undefined : active.unfiltered)}{tabBtn('archived', 'Archived', archived.data === null ? undefined : archived.unfiltered)}</div>
      {tab === 'active' && (
        <DataGrid columns={columns(true, { caption: 'Archive', icon: 'fa-archive', path: (id) => `Ticket/make/archived/${id}`, what: 'Archiving the ticket' })} data={active.rows} rowKey={(r) => r.ticketId} rowImportantStyle={(r) => ROW_COLORS[r.highlightColor]}
          loading={active.loading && active.data === null} server={{ total: active.total, page: active.page, onQuery: active.onQuery }} />
      )}
      {tab === 'archived' && (
        <DataGrid columns={columns(false, { caption: 'Make Active', icon: 'fa-undo', path: (id) => `Ticket/make/active/${id}`, what: 'Making the ticket active' })} data={archived.rows} rowKey={(r) => r.ticketId} rowImportantStyle={(r) => ROW_COLORS[r.highlightColor]}
          loading={archived.loading && archived.data === null} server={{ total: archived.total, page: archived.page, onQuery: archived.onQuery }} />
      )}
    </>
  );
}
