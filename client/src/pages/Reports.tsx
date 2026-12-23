import { api } from '../api/client';
import { SharedDateRangeField } from '../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../state/dateRange';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { ErrorBanner } from '../components/ErrorBanner';
import { DataGrid, type Column } from '../components/DataGrid';
import { useActiveNav } from '../components/AuthLayout';
import { formatDate, str } from '../lib/format';
import { useServerGrid } from '../lib/useServerGrid';
import { useSession } from '../state/session';
import { ActionMenu } from '../ui/ActionMenu';
import { PageHeader } from '../ui/PageHeader';
import type { ReportsGridViewModel } from '../types/wire';

const s = (v: string | null | undefined) => v ?? '';
const monthText = (r: ReportsGridViewModel) => formatDate(r.startDate, 'MMM, yyyy');
const createdText = (r: ReportsGridViewModel) => formatDate(r.creationDate, 'dd-MMM-yyyy');
const cell = { headerClass: 'grid-cell-class' };
const right = { cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class' };

// The server searches, filters, sorts and pages (server/src/grids/specs/customer.ts, pinned to src/lib/gridSpecs/customer.ts by the golden file); these columns only say how a cell looks.
const columns: Column<ReportsGridViewModel>[] = [
  { key: 'Region', caption: 'Region', width: '5%', ...cell, render: (r) => s(r.region) },
  { key: 'Department', caption: 'Department', width: '20%', ...cell, render: (r) => s(r.department) },
  { key: 'StartDate', caption: 'Report Month', width: '10%', ...cell, render: (r) => <span>{monthText(r)}</span> },
  { key: 'CreationDate', caption: 'Created Date', width: '10%', ...cell, render: (r) => <span>{createdText(r)}</span> },
  { key: 'TotalAmount', caption: 'Amount Reimbursed', width: '10%', ...right, render: (r) => str(r.totalAmount) },
  { key: 'TotalItems', caption: 'Items Reimbursed', width: '10%', ...right, render: (r) => str(r.totalItems) },
  {
    key: 'ReportsId', caption: 'Action', width: '10%', filterable: false, sortable: false, searchable: false, stickyRight: true, ...cell,
    render: (r) => (
      <div className="ui-cell-actions">
        {/* plain GET download link to Reports/download/:id (the server checks the owner and answers the CSV). The stored ReportLink is a server file path
            (imageupload/<guid>.csv) that is deliberately not served, so it must not be used as the href. */}
        <ActionMenu items={[{ kind: 'link', label: 'Download Report', icon: 'fa-download', href: api.url(`Reports/download/${encodeURIComponent(r.reportsId)}`) }]} />
      </div>
    ),
  },
];

export default function Reports() {
  useActiveNav('reports');
  const session = useSession();
  const gated = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  // the server searches, filters, sorts and pages
  const { range } = useDateRange();
  const grid = useServerGrid<ReportsGridViewModel>({ path: 'Reports/grid', get: api.get, params: rangeParams(range), enabled: gated, what: 'Loading the reports' });

  if (!gated) return <LogOff />;

  return (
    <>
      <PageHeader title="Reports" subtitle="Your monthly reimbursement reports, ready to download." />
      <ErrorBanner message={grid.error} />
      <TopProgress active={grid.loading} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.reportsId} loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }}
        toolbar={<SharedDateRangeField />} />
    </>
  );
}
