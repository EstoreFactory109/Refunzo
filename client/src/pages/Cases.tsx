import { useEffect, useState } from 'react';
import { SharedDateRangeField } from '../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../state/dateRange';
import { api } from '../api/client';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { ErrorBanner } from '../components/ErrorBanner';
import { DataGrid, type Column } from '../components/DataGrid';
import { useActiveNav } from '../components/AuthLayout';
import { formatDate, str } from '../lib/format';
import { errorText } from '../lib/errors';
import { useServerGrid } from '../lib/useServerGrid';
import { ZERO_GUID } from '../lib/guid';
import { useSession } from '../state/session';
import { ActionMenu } from '../ui/ActionMenu';
import { CaseChip } from '../ui/Chip';
import { PageHeader } from '../ui/PageHeader';
import { TokenSelect } from '../ui/TokenSelect';
import type { CasesGridViewModel, PersonTokenViewModel } from '../types/wire';

const s = (v: string | null | undefined) => v ?? '';
const lastUpdatedText = (r: CasesGridViewModel) => (r.lastUpdated ? formatDate(r.lastUpdated, 'dd-MMM-yyyy') : '');
const cell = { headerClass: 'grid-cell-class' };
const right = { cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class' };

// The server searches, filters, sorts and pages (server/src/grids/specs/customer.ts, pinned to src/lib/gridSpecs/customer.ts by the golden file); these columns only say how a cell looks.
const columns: Column<CasesGridViewModel>[] = [
  { key: 'Region', caption: 'Region', width: '10%', ...cell, render: (r) => s(r.region) },
  { key: 'LastUpdated', caption: 'Last Updated', width: '15%', ...cell, render: (r) => <span>{lastUpdatedText(r)}</span> },
  { key: 'CaseId', caption: 'Case Id', width: '10%', ...cell, render: (r) => s(r.caseId) },
  { key: 'CaseSource', caption: 'Type', width: '10%', ...cell, render: (r) => s(r.caseSource) },
  { key: 'Discrepancy', caption: 'Discrepancy', width: '10%', ...right, render: (r) => str(r.discrepancy) },
  { key: 'Expected', caption: 'Expected', width: '10%', ...right, render: (r) => str(r.expected) },
  { key: 'Reimbursed', caption: 'Reimbursed', width: '10%', ...right, render: (r) => str(r.reimbursed) },
  { key: 'CaseStatus', caption: 'Status', width: '10%', ...cell, render: (r) => <CaseChip status={r.caseStatus} /> },
  {
    key: 'Id', caption: 'Action', width: '15%', filterable: false, sortable: false, searchable: false, stickyRight: true, ...cell,
    render: (r) => (
      <div className="ui-cell-actions">
        <ActionMenu items={[{ kind: 'link', label: 'View Case', icon: 'fa-external-link-alt', external: true, href: `${s(r.caseUrlDomain)}/cu/case-dashboard/view-case?ref=sc_cd_lobby_vc_v3&ie=UTF&caseID=${s(r.caseId)}` }]} />
      </div>
    ),
  },
];

export default function Cases() {
  useActiveNav('cases');
  const session = useSession();
  const gated = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  const [currentToken, setCurrentToken] = useState(ZERO_GUID);
  const [tokensLoading, setTokensLoading] = useState(gated);
  const [tokenError, setTokenError] = useState('');
  // the seller select is a pre-filter the server applies; the grid's own search / filters / sort / page ride along
  const { range } = useDateRange();
  const grid = useServerGrid<CasesGridViewModel>({ path: 'Reports/grid/cases', get: api.get, params: { token: currentToken === ZERO_GUID ? undefined : currentToken, ...rangeParams(range) }, enabled: gated, what: 'Loading the cases' });

  useEffect(() => {
    // nothing is requested before the session gate passes
    if (!gated) return;
    let cancelled = false;
    api.get<PersonTokenViewModel[]>('Authentication/person/tokens')
      .then((t) => { if (!cancelled) setPersonTokens([{ id: ZERO_GUID, region: 'ALL', sellerPartnerId: '', sellerName: 'ALL', isInError: false }, ...(t ?? [])]); })
      .catch((e) => { if (!cancelled) setTokenError(errorText(e, 'Loading the cases')); })
      .finally(() => { if (!cancelled) setTokensLoading(false); });
    return () => { cancelled = true; };
  }, [gated]);

  if (!gated) return <LogOff />;

  return (
    <>
      <PageHeader title="Cases" subtitle="The cases opened with Amazon for your shipments." />
      <ErrorBanner message={tokenError || grid.error} />
      <TopProgress active={grid.loading || tokensLoading} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.id} loading={grid.loading && grid.data === null}
        toolbar={<><SharedDateRangeField undated /><TokenSelect tokens={personTokens} value={currentToken} onChange={setCurrentToken} loading={tokensLoading && personTokens.length === 0} /></>} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
    </>
  );
}
