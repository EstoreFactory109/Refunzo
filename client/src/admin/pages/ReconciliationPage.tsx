import { useState } from 'react';
import { SharedDateRangeField } from '../../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../../state/dateRange';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { ActionMenu } from '../../ui/ActionMenu';
import { PageHeader } from '../../ui/PageHeader';
import { CaseChip, ClaimChip, RuleChip } from '../../ui/Chip';
import { formatDate } from '../../lib/format';
import { Modal } from '../../components/Modal';
import { TopProgress } from '../../ui/TopProgress';
import { errorText, responseError } from '../../lib/errors';
import { useServerGrid } from '../../lib/useServerGrid';
import { get, send } from '../api';
import { ClientMerchantSelects, guidEq, useClientMerchant } from '../clientMerchant';
import { useAdminNav, type AdminNavKey } from '../AdminLayout';
import { ROW_COLORS, money0 } from '../lib';
import { ZERO_GUID } from '../state/session';

/** The columns every reconciliation row has (the Backend* grid view models of the six pages). */
export interface ReconRow {
  personId: string;
  personTokenId: string;
  expectedAmount: number | null;
  reimbursedAmount: number | null;
  caseId: string | null;
  caseStatus: string | null;
  highlightColor: number;
  [key: string]: unknown;
}

export interface ReconConfig {
  nav: AdminNavKey;
  /** <h2> text, e.g. "Lost Inventory Reconciliation" */
  title: string;
  /** controller name: `api/<controller>/grid/view/model` ... */
  controller: string;
  /** the row's own id property in the grid view model (lostInventoryId ...) and in the Update*CaseViewModel */
  idKey: string;
  /** the columns before "Reimbursed" (Fn SKU ... Expected Amount ... Currency) */
  columns: Column<ReconRow>[];
  /** columns after "Action" (the shipments' file downloads) */
  trailing?: Column<ReconRow>[];
  /** unique key of a row when the id alone is not (shipments: the same ShipmentId can exist for two clients); default: the id */
  rowKey?: (r: ReconRow) => string;
  /** width of the Reimbursed / Case Id / Case Status / Action columns (8% on every page except Shipments, 10%) */
  tailWidth?: string;
  /** Case Id aligned left (Shipments only; the other pages right-align it) */
  caseIdLeft?: boolean;
  /** the Case Id as a link (to Seller Central) while not editing */
  caseLink?: (r: ReconRow) => string | null;
  /** extra values that tell the server WHICH row is meant (sent as `personTokenId` in the update body and as a query value on highlight / delete) */
  scope?: (r: ReconRow) => string | null;
  /** a line shown above the list (Shipments: Amazon's one-claim-per-shipment rule) */
  note?: string;
  /** Shipments: an "Eligible" tick box, the day the team saw "Eligible for investigation" in Seller Central (opens the claim that day) */
  eligible?: boolean;
}

/** Days Left: blank without a deadline; red in the last 7 days of a claim that can still be filed (Open / Check window). */
function DaysLeft({ days, status }: { days: number | null | undefined; status: string }) {
  if (days === null || days === undefined) return null;
  const live = status === 'Open' || status === 'Check window';
  return <span className={live && days <= 7 ? 'text-danger fw-bold' : undefined}>{days}</span>;
}

const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
// the Blazor columns give most cells NO class and only the header `grid-cell-class` (the number columns also `grid-cell-class-right` on the cells)
const cell = { headerClass: 'grid-cell-class' };
const right = { cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class' };
const STATUSES = ['Open', 'Pending', 'Resolved'];

/** Column helpers the six page configs use. */
// The server searches, filters, sorts and pages (server/src/grids/specs/admin.ts, pinned to src/lib/gridSpecs/admin.ts by the golden file); these columns only say how a cell looks.
export const col = {
  text: (key: string, caption: string, width: string): Column<ReconRow> => ({ key, caption, width, ...cell, render: (r) => s(r[key]) }),
  num: (key: string, caption: string, width: string): Column<ReconRow> => ({ key, caption, width, ...right, render: (r) => s(r[key]) }),
  /** a money column shown as `Math.Round(x ?? 0).ToString("N0")` */
  money: (key: string, caption: string, width: string): Column<ReconRow> => ({
    key, caption, width, ...right, render: (r) => <span>{money0(r[key] as number | null)}</span>,
  }),
  /** a date shown as dd-MMM-yyyy */
  date: (key: string, caption: string, width: string, fmt: (iso: string | null | undefined) => string): Column<ReconRow> => ({
    key, caption, width, ...cell, render: (r) => <span>{fmt(r[key] as string | null)}</span>,
  }),
};

interface Edit { reimbursedAmount: number | null; caseId: string; caseStatus: string }

/**
 * The seven reconciliation pages of the back office share this one page (their Blazor code is a copy per page): pick lists, a grid of every client's
 * rows filtered in the browser by client / merchant, inline edit of Reimbursed / Case Id / Case Status, a colour select per row and a delete confirmation.
 * Differences kept from the Blazor pages: the grid loads all rows once; "Cancel" (the X) now also discards what was typed (the Blazor row kept it).
 */
export default function ReconciliationPage({ config }: { config: ReconConfig }) {
  useAdminNav(config.nav);
  const pick = useClientMerchant();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [deleteRow, setDeleteRow] = useState<ReconRow | null>(null);
  const idOf = (r: ReconRow) => s(r[config.idKey]);
  const keyOf = (r: ReconRow) => (config.rowKey ? config.rowKey(r) : idOf(r));
  const scopeQuery = (r: ReconRow) => { const t = config.scope?.(r); return t ? `?personTokenId=${encodeURIComponent(t)}` : ''; };

  // The server searches, filters, sorts and pages the rows of every client the user may see. The client / merchant selects are pre-filters it applies (OnReadData: client + merchant,
  // else client, else everybody - a merchant alone is ignored); the grid's own search / filters / sort / page ride along.
  // the shared period: the day each claim happened; lost inventory and fees have no day, so no picker there
  const { range } = useDateRange();
  const dated = config.nav !== 'lost' && config.nav !== 'fees';
  const grid = useServerGrid<ReconRow>({
    path: `${config.controller}/grid/view/model`, get, what: 'Loading the grid', enabled: pick.ready, // one request, with the final client / merchant
    params: { personId: guidEq(pick.clientId, ZERO_GUID) ? undefined : pick.clientId, personTokenId: guidEq(pick.merchantId, ZERO_GUID) ? undefined : pick.merchantId, ...(dated ? rangeParams(range) : {}) },
  });
  const load = () => grid.reload();
  /** a grid sorted / filtered by the colour column asks again after an accepted colour change, so the row moves as it always did */
  const byColour = () => grid.query?.sort?.key === 'highlightColor' || (grid.query?.filters['highlightColor'] ?? '').trim() !== '';

  const startEdit = (r: ReconRow) => setEdits((e) => ({ ...e, [keyOf(r)]: { reimbursedAmount: r.reimbursedAmount, caseId: s(r.caseId), caseStatus: s(r.caseStatus) } }));
  const stopEdit = (id: string) => setEdits((e) => { const n = { ...e }; delete n[id]; return n; });
  const patchEdit = (id: string, p: Partial<Edit>) => setEdits((e) => ({ ...e, [id]: { ...e[id]!, ...p } }));

  const save = async (r: ReconRow) => {
    const id = idOf(r), key = keyOf(r), edit = edits[key];
    if (!edit) return;
    setError('');
    setIsLoading(true);
    try {
      const token = config.scope?.(r);
      const res = await send('POST', `${config.controller}/update/case/information`, { [config.idKey]: id, ...(token ? { personTokenId: token } : {}), caseId: edit.caseId, caseStatus: edit.caseStatus, reimbursedAmount: edit.reimbursedAmount });
      if (!res.ok) { setError(responseError(res, 'Saving the case')); return; }
      grid.patchRows((a) => a.map((x) => (keyOf(x) === key ? { ...x, caseId: edit.caseId, caseStatus: edit.caseStatus, reimbursedAmount: edit.reimbursedAmount } : x)));
      stopEdit(key);
      void grid.reload(); // the saved case may change what a search / filter / sort on the page matches
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Saving the case'));
    } finally {
      setIsLoading(false);
    }
  };

  const setColor = async (r: ReconRow, color: number) => {
    const key = keyOf(r);
    grid.patchRows((a) => a.map((x) => (keyOf(x) === key ? { ...x, highlightColor: color } : x)));
    try {
      const res = await send('POST', `${config.controller}/highlight/${encodeURIComponent(idOf(r))}/${color}${scopeQuery(r)}`);
      if (!res.ok) { setError(responseError(res, 'Changing the colour')); await load(); } else if (byColour()) void load();
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Changing the colour'));
      await load();
    }
  };

  const setEligible = async (r: ReconRow, checked: boolean) => {
    const key = keyOf(r);
    grid.patchRows((a) => a.map((x) => (keyOf(x) === key ? { ...x, eligibleCheckedOn: checked ? new Date().toISOString() : null } : x)));
    const q = scopeQuery(r);
    try {
      const res = await send('POST', `${config.controller}/eligible/${encodeURIComponent(idOf(r))}${q}${q ? '&' : '?'}checked=${checked}`);
      if (!res.ok) setError(responseError(res, 'Saving the eligibility'));
      await load(); // the claim's status and window change with it
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Saving the eligibility'));
      await load();
    }
  };

  const doDelete = async () => {
    const r = deleteRow;
    setDeleteRow(null);
    if (!r) return;
    stopEdit(keyOf(r));
    setError('');
    setIsLoading(true);
    try {
      const res = await send('DELETE', `${config.controller}/delete/${encodeURIComponent(idOf(r))}${scopeQuery(r)}`);
      if (!res.ok) setError(responseError(res, 'Deleting the row'));
      await load();
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Deleting the row'));
    } finally {
      setIsLoading(false);
    }
  };

  const tail = config.tailWidth ?? '8%';
  const columns: Column<ReconRow>[] = [
    ...config.columns,
    ...(config.eligible ? [{
      key: 'eligibleCheckedOn', caption: 'Eligible', width: tail, ...cell,
      render: (r: ReconRow) => (
        <label className="d-inline-flex align-items-center gap-1 mb-0">
          <input type="checkbox" className="form-check-input" aria-label={`${idOf(r)} is eligible for investigation`} checked={!!r.eligibleCheckedOn}
            onChange={(ev) => void setEligible(r, ev.target.checked)} />
          {r.eligibleCheckedOn ? <small>{formatDate(r.eligibleCheckedOn as string, 'dd-MMM-yyyy')}</small> : null}
        </label>
      ),
    } as Column<ReconRow>] : []),
    // the claim's window (server/src/claims/claimRules.ts): whether it can still be filed, and the last day to file it
    { key: 'claimStatus', caption: 'Claim Status', width: tail, ...cell, render: (r) => <ClaimChip status={s(r.claimStatus)} /> },
    { key: 'claimableUntil', caption: 'Claim By', width: tail, ...cell, render: (r) => <span>{r.claimableUntil ? formatDate(r.claimableUntil as string, 'dd-MMM-yyyy') : ''}</span> },
    // days to the last day to file, red in the last week of a claim that can still be filed
    { key: 'daysLeft', caption: 'Days Left', width: tail, ...right, render: (r) => <DaysLeft days={r.daysLeft as number | null} status={s(r.claimStatus)} /> },
    // how sure the rule behind the claim is (Confirmed / Secondary / Estimate / Unconfirmed), with its warning
    { key: 'rule', caption: 'Rule', width: tail, ...cell, render: (r) => <RuleChip rule={s(r.rule)} note={s(r.ruleNote)} /> },
    // what a unit is valued at (server/src/claims/valuation.ts): "Amazon's estimate" means no cost was entered, so the amount is blank
    { key: 'valuation', caption: 'Valued At', width: tail, ...cell, render: (r) => <span>{s(r.valuation)}</span> },
    {
      key: 'reimbursedAmount', caption: 'Reimbursed', width: tail, ...right,
      render: (r) => {
        const e = edits[keyOf(r)];
        return e
          ? <input type="number" step="0.01" aria-label="Reimbursed" className="form-control" value={e.reimbursedAmount ?? ''}
              onChange={(ev) => patchEdit(keyOf(r), { reimbursedAmount: ev.target.value === '' ? null : Number(ev.target.value) })} />
          : <span>{money0(r.reimbursedAmount)}</span>;
      },
    },
    {
      key: 'caseId', caption: 'Case Id', width: tail, ...(config.caseIdLeft ? cell : right),
      render: (r) => {
        const e = edits[keyOf(r)];
        if (e) return <input aria-label="Case Id" className="form-control" value={e.caseId} onChange={(ev) => patchEdit(keyOf(r), { caseId: ev.target.value })} />;
        const href = config.caseLink?.(r);
        return href ? <a target="_blank" rel="noreferrer" href={href}>{s(r.caseId)}</a> : <span>{s(r.caseId)}</span>;
      },
    },
    {
      key: 'caseStatus', caption: 'Case Status', width: tail, ...cell,
      render: (r) => {
        const e = edits[keyOf(r)];
        return e
          ? <select aria-label="Case Status" className="form-control" value={e.caseStatus} onChange={(ev) => patchEdit(keyOf(r), { caseStatus: ev.target.value })}>
              {!STATUSES.includes(e.caseStatus) && <option value={e.caseStatus}>{e.caseStatus}</option>}
              {STATUSES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          : <CaseChip status={r.caseStatus} />;
      },
    },
    {
      key: 'highlightColor', caption: 'Action', width: tail, ...cell, stickyRight: !config.trailing,
      render: (r) => {
        const key = keyOf(r);
        return edits[key] ? (
          <div className="ui-cell-actions">
            <button className="btn ui-icon-btn is-ok" type="button" aria-label="Save" title="Save" onClick={() => void save(r)}><i className="fa fa-check" /></button>
            <button className="btn ui-icon-btn" type="button" aria-label="Cancel" title="Cancel" onClick={() => stopEdit(key)}><i className="fa fa-times" /></button>
          </div>
        ) : (
          <div className="ui-cell-actions">
            <ActionMenu items={[
              { label: 'Edit', icon: 'fa-pen', onSelect: () => startEdit(r) },
              { label: 'Delete', icon: 'fa-trash', danger: true, onSelect: () => setDeleteRow(r) },
              { kind: 'divider' },
              { kind: 'colours', value: r.highlightColor, onChange: (v) => void setColor(r, v) },
            ]} />
          </div>
        );
      },
    },
    ...(config.trailing ?? []),
  ];

  return (
    <>
      <PageHeader title={config.title} subtitle="Filter by client and merchant, then edit the case details or colour-mark a row." />
      {config.note && <div className="alert alert-info py-2" role="note">{config.note}</div>}
      <ErrorBanner message={error || grid.error || pick.error} onClose={() => { setError(''); grid.setError(''); }} />
      <TopProgress active={isLoading || grid.loading || !pick.loaded} />
      <DataGrid columns={columns} data={grid.rows} rowKey={keyOf} rowImportantStyle={(r) => ROW_COLORS[r.highlightColor]}
        toolbar={<>{dated && <SharedDateRangeField undated />}<ClientMerchantSelects pick={pick} /></>}
        loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
      <Modal open={deleteRow !== null} title="Confirmation" size="sm" onClose={() => setDeleteRow(null)}
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setDeleteRow(null)}>No</button>
            <button type="button" className="btn btn-danger" onClick={() => void doDelete()}>Yes</button>
          </>
        )}>
        <span>Are you sure to delete this Row?</span>
      </Modal>
    </>
  );
}
