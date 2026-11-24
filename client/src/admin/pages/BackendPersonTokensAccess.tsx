import { useEffect, useState } from 'react';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { TopProgress } from '../../ui/TopProgress';
import { PageHeader } from '../../ui/PageHeader';
import { SearchableSelect } from '../../ui/SearchableSelect';
import { errorText, responseError } from '../../lib/errors';
import { str } from '../../lib/format';
import { get, send } from '../api';
import { useAdminNav } from '../AdminLayout';
import { guidEq } from '../clientMerchant';
import { useAdminSession } from '../state/session';
import type { AdminBackendPersonsTokenAccessViewModel as Access, AdminBackendPersonsViewModel, AdminPersonTokenClientViewModel } from '../types/wire';

const cell = { cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' };
const newGuid = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12));

/**
 * BackendPersonTokensAccess.razor ("/backendpersontokensaccess", "Access Configuration", IsAdmin only): tick which client / merchant tokens a back-office user may see.
 * The grid merges every token with the user's saved grants; "Save Configuration" sends all rows. Fixes: only IsAdmin can open it (the server checks too), an empty list
 * of users no longer crashes the page, and a save says so (or says why it failed).
 */
export default function BackendPersonTokensAccess() {
  useAdminNav('access');
  const { isAdmin } = useAdminSession();
  const [people, setPeople] = useState<AdminBackendPersonsViewModel[]>([]);
  const [selected, setSelected] = useState('');
  const [rows, setRows] = useState<Access[]>([]);
  const [isLoading, setIsLoading] = useState(isAdmin); // the first paint is already the placeholder
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    void (async () => {
      setIsLoading(true);
      try {
        const list = (await get<AdminBackendPersonsViewModel[]>('Person/backend/persons')) ?? [];
        if (cancelled) return;
        setPeople(list);
        if (list.length > 0) setSelected(list[0]!.id);
      } catch (e) {
        console.error(e);
        if (!cancelled) setError(errorText(e, 'Loading the users'));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isAdmin]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    void (async () => {
      setIsLoading(true);
      setError('');
      setSaved(false);
      try {
        const [tokens, grants] = await Promise.all([
          get<AdminPersonTokenClientViewModel[]>(`Person/client/token?backendPersonId=${encodeURIComponent(selected)}`),
          get<Access[]>(`Authentication/token/access?backendPersonId=${encodeURIComponent(selected)}`),
        ]);
        if (cancelled) return;
        const merged: Access[] = [...(grants ?? [])];
        for (const t of tokens ?? []) {
          const display = { clientName: t.clientName, clientEmail: t.clientEmail, merchantName: t.merchantName, region: t.region, sellerPartnerId: t.sellerPartnerId };
          const existing = merged.find((g) => guidEq(g.backendPersonId, t.backendPersonId) && guidEq(g.personTokenId, t.personTokenId));
          if (existing) Object.assign(existing, display);
          else merged.push({ id: newGuid(), backendPersonId: t.backendPersonId, personId: t.personId, personTokenId: t.personTokenId, permissionGranted: false, ...display });
        }
        setRows(merged);
      } catch (e) {
        console.error(e);
        if (!cancelled) setError(errorText(e, 'Loading the access list'));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selected]);

  const save = async () => {
    if (rows.length === 0) return;
    setError('');
    setSaved(false);
    setIsLoading(true);
    try {
      const r = await send('POST', 'Authentication/token/save/access', rows);
      if (!r.ok) setError(responseError(r, 'Saving the configuration'));
      else setSaved(true);
    } catch (e) {
      console.error(e);
      setError(errorText(e, 'Saving the configuration'));
    } finally {
      setIsLoading(false);
    }
  };

  if (!isAdmin) return <p role="alert">Only an administrator can configure access.</p>;
  const selectedPerson = people.find((p) => guidEq(p.id, selected));

  const columns: Column<Access>[] = [
    { key: 'clientName', caption: 'Client Name', width: '8%', ...cell, value: (r) => str(r.clientName) },
    { key: 'clientEmail', caption: 'Client Email', width: '8%', ...cell, value: (r) => str(r.clientEmail) },
    { key: 'merchantName', caption: 'Merchant Name', width: '8%', ...cell, value: (r) => str(r.merchantName) },
    { key: 'region', caption: 'Region', width: '8%', ...cell, value: (r) => str(r.region) }, // the Blazor caption said "Merchant Email" over this column
    { key: 'sellerPartnerId', caption: 'SellerPartnerId', width: '8%', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class', value: (r) => str(r.sellerPartnerId) },
    {
      key: 'permissionGranted', caption: 'Grant Permission', width: '8%', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class', value: (r) => r.permissionGranted, filterText: (r) => str(r.permissionGranted),
      render: (r) => (
        <label className="ui-switch">
          <input type="checkbox" aria-label={`Grant ${str(r.clientName)} ${str(r.merchantName)}`} checked={r.permissionGranted}
            onChange={(e) => { const v = e.target.checked; setSaved(false); setRows((all) => all.map((x) => (x.id === r.id ? { ...x, permissionGranted: v } : x))); }} />
          <span className="ui-switch-track" />
        </label>
      ),
    },
  ];

  const granted = rows.filter((r) => r.permissionGranted).length;
  return (
    <>
      <PageHeader title="Access Configuration" subtitle="Choose which clients and merchants a back-office user can see and change."
        actions={!selectedPerson?.isAdmin && <button type="button" className="btn btn-primary" onClick={() => void save()}><i className="fa fa-save" aria-hidden="true" /> Save Configuration</button>} />
      <div className="ui-card ui-toolbar">
        <div className="ui-field" style={{ maxWidth: 460 }}>
          <span className="ui-label">Person to authorize</span>
          <SearchableSelect ariaLabel="Person" value={selected} onChange={setSelected} searchPlaceholder="Search people…"
            options={people.map((p) => ({ value: p.id, label: `${p.name} - ${p.email}` }))} />
        </div>
        {selectedPerson && !selectedPerson.isAdmin && <span className="ui-grid-count" style={{ paddingBottom: 10 }}>{granted} of {rows.length} merchants granted</span>}
      </div>
      <ErrorBanner message={error} onClose={() => setError('')} />
      {saved && <div className="ui-alert tone-green" role="status"><i className="fa fa-check-circle" aria-hidden="true" /><span className="ui-alert-text">Configuration saved.</span></div>}
      <TopProgress active={isLoading} />
      {selectedPerson?.isAdmin ? (
        <div className="ui-card ui-card-pad"><i className="fa fa-shield-alt" aria-hidden="true" style={{ color: 'var(--accent)', marginRight: 10 }} /><strong>This user is an Administrator and has access to all modules.</strong></div>
      ) : (
        <DataGrid columns={columns} data={rows} rowKey={(r) => r.id} defaultPageSize={100} loading={isLoading} />
      )}
    </>
  );
}
