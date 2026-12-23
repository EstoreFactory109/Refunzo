import { useState } from 'react';
import { SharedDateRangeField } from '../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../state/dateRange';
import { api } from '../api/client';
import { useActiveNav } from '../components/AuthLayout';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { ErrorBanner } from '../components/ErrorBanner';
import { DataGrid, type Column } from '../components/DataGrid';
import { formatDate } from '../lib/format';
import { errorText, responseError } from '../lib/errors';
import { useSession } from '../state/session';
import type { NotificationGridViewModel } from '../types/wire';
import { highlightTone } from '../lib/highlight';
import { useServerGrid } from '../lib/useServerGrid';
import { ActionMenu } from '../ui/ActionMenu';
import { PageHeader } from '../ui/PageHeader';

const s = (v: string | null | undefined) => v ?? '';
const timeText = (r: NotificationGridViewModel) => formatDate(r.notificationDate, 'dd-MMM-yyyy hh:mm tt');
const cell = { headerClass: 'grid-cell-class' };

export default function Notifications() {
  useActiveNav(null); // the original sets every Layout.XActive to "": no menu item is highlighted
  const session = useSession();
  const gated = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  // the server searches, filters, sorts and pages (real-time table: always read live, never cached)
  const { range } = useDateRange();
  const grid = useServerGrid<NotificationGridViewModel>({ path: 'Notification/grid/data', get: api.get, params: rangeParams(range), enabled: gated, what: 'Loading the notifications' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const dismissNotification = async (notificationId: string) => {
    setError('');
    setBusy(true);
    try {
      const r = await api.send('POST', `Notification/dismiss/${notificationId}`, {});
      if (!r.ok) setError(responseError(r, 'Deleting the notification'));
    } catch (e) {
      setError(errorText(e, 'Deleting the notification'));
    } finally {
      setBusy(false);
    }
    grid.reload();
  };

  /** The row is recoloured right away; when the server does not accept the change, the error is shown and the page is reloaded. A grid sorted / filtered by colour is reloaded after the change, so rows move as they always did. */
  const onRowStylingUpdated = async (notificationId: string, color: number) => {
    setError('');
    grid.patchRows((rs) => rs.map((r) => (r.id === notificationId ? { ...r, highlightColor: color } : r)));
    let failure = '';
    try {
      const r = await api.send('POST', `Notification/highlight/${notificationId}/${color}`, {});
      if (!r.ok) failure = responseError(r, 'Changing the colour');
    } catch (e) {
      failure = errorText(e, 'Changing the colour');
    }
    if (failure !== '') {
      grid.reload();
      setError(failure);
    } else if (grid.query?.sort?.key === 'HighlightColor' || (grid.query?.filters['HighlightColor'] ?? '').trim() !== '') grid.reload();
  };

  if (!gated) return <LogOff />;

  const columns: Column<NotificationGridViewModel>[] = [
    { key: 'Region', caption: 'Region', width: '10%', ...cell, render: (r) => s(r.region) },
    { key: 'BackendPersonName', caption: 'Created By', width: '15%', ...cell, render: (r) => s(r.backendPersonName) },
    { key: 'NotificationId', caption: 'Concerned Id', width: '10%', ...cell, render: (r) => s(r.notificationId) },
    { key: 'NotificattionMessage', caption: 'Message', width: '35%', ...cell, cellClass: 'ui-wrap', render: (r) => s(r.notificattionMessage) },
    { key: 'NotificationDate', caption: 'UTC Time', width: '10%', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class', render: timeText },
    {
      key: 'HighlightColor', caption: 'Action', width: '10%', ...cell, searchable: false, stickyRight: true,
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu items={[
            { label: 'Delete', icon: 'fa-trash', danger: true, onSelect: () => { void dismissNotification(r.id); } },
            { kind: 'divider' },
            { kind: 'colours', value: r.highlightColor, onChange: (v) => { void onRowStylingUpdated(r.id, v); } },
          ]} />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Notifications" subtitle="Messages from our team about your cases." />
      <ErrorBanner message={error || grid.error} />
      <TopProgress active={grid.loading || busy} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.id} rowTone={(r) => highlightTone(r.highlightColor)} loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }}
        toolbar={<SharedDateRangeField />} />
    </>
  );
}
