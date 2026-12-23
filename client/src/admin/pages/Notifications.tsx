import { useState } from 'react';
import { SharedDateRangeField } from '../../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../../state/dateRange';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PageHeader } from '../../ui/PageHeader';
import { TopProgress } from '../../ui/TopProgress';
import { errorText, responseError } from '../../lib/errors';
import { formatDate, str } from '../../lib/format';
import { get, send } from '../api';
import { useServerGrid } from '../../lib/useServerGrid';
import { useAdminNav } from '../AdminLayout';
import { ROW_COLORS } from '../lib';
import { ActionMenu } from '../../ui/ActionMenu';
import type { AdminNotificationGridViewModel } from '../types/wire';

const cell = { cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' };
const timeText = (r: AdminNotificationGridViewModel) => formatDate(r.notificationDate, 'dd-MMM-yyyy hh:mm tt');

/** Home.razor ("/home", menu label "Notifications"): what the customer side raised for the back office. Delete = dismiss. */
export default function Notifications() {
  useAdminNav('notification');
  // the server searches, filters, sorts and pages (a real-time table: read live)
  const { range } = useDateRange();
  const grid = useServerGrid<AdminNotificationGridViewModel>({ path: 'BackendNotification/grid/data', get, params: rangeParams(range), what: 'Loading the notifications' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const dismiss = async (id: string) => {
    setError('');
    setBusy(true);
    try {
      const r = await send('POST', `BackendNotification/dismiss/${id}`);
      if (!r.ok) setError(responseError(r, 'Deleting the notification'));
      void grid.reload();
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Deleting the notification'));
    } finally {
      setBusy(false);
    }
  };
  /** The row is recoloured at once; a refused change shows a message and reloads. A list sorted / filtered by colour is asked again after an accepted change. */
  const setColor = async (row: AdminNotificationGridViewModel, color: number) => {
    grid.patchRows((a) => a.map((x) => (x.id === row.id ? { ...x, highlightColor: color } : x)));
    try {
      const r = await send('POST', `BackendNotification/highlight/${row.id}/${color}`);
      if (!r.ok) { setError(responseError(r, 'Changing the colour')); void grid.reload(); }
      else if (grid.query?.sort?.key === 'highlightColor' || (grid.query?.filters['highlightColor'] ?? '').trim() !== '') void grid.reload();
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Changing the colour'));
      void grid.reload();
    }
  };

  const columns: Column<AdminNotificationGridViewModel>[] = [
    { key: 'region', caption: 'Region', width: '5%', ...cell, render: (r) => str(r.region) },
    { key: 'clientName', caption: 'Client', width: '15%', ...cell, render: (r) => str(r.clientName) },
    { key: 'merchantName', caption: 'Merchant', width: '15%', ...cell, render: (r) => str(r.merchantName) },
    { key: 'notificationId', caption: 'Concerned Id', width: '10%', ...cell, render: (r) => str(r.notificationId) },
    { key: 'notificattionMessage', caption: 'Message', width: '35%', ...cell, cellClass: 'ui-wrap', render: (r) => str(r.notificattionMessage) }, // sic: the typo is the real JSON property
    { key: 'notificationDate', caption: 'UTC Time', width: '10%', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class', render: (r) => <span>{timeText(r)}</span> },
    {
      key: 'highlightColor', caption: 'Action', width: '10%', ...cell, stickyRight: true,
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu items={[
            { label: 'Delete', icon: 'fa-trash', danger: true, onSelect: () => void dismiss(r.id) },
            { kind: 'divider' },
            { kind: 'colours', value: r.highlightColor, onChange: (v) => void setColor(r, v) },
          ]} />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Notifications" subtitle="Messages sent to clients about their cases." />
      <ErrorBanner message={error || grid.error} onClose={() => { setError(''); grid.setError(''); }} />
      <TopProgress active={grid.loading || busy} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.id} rowImportantStyle={(r) => ROW_COLORS[r.highlightColor]}
        loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} toolbar={<SharedDateRangeField />} />
    </>
  );
}
