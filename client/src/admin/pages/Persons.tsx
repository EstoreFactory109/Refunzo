import { useState } from 'react';
import { Modal } from '../../components/Modal';
import { Notice } from '../../ui/Notice';
import { Field } from '../../ui/Field';
import { PasswordInput } from '../../ui/PasswordInput';
import { PASSWORD_RULE_MESSAGE, isStrongPassword } from '../../lib/passwordRules';
import { useAdminSession } from '../state/session';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PageHeader } from '../../ui/PageHeader';
import { ActionMenu, type ActionItem } from '../../ui/ActionMenu';
import { Chip } from '../../ui/Chip';
import { TopProgress } from '../../ui/TopProgress';
import { errorText, responseError } from '../../lib/errors';
import { str } from '../../lib/format';
import { get, send } from '../api';
import { useServerGrid } from '../../lib/useServerGrid';
import { useAdminNav } from '../AdminLayout';
import type { AdminPersonsViewModel } from '../types/wire';

const cell = { cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' };
const STATUS_TEXT: Record<number, string> = { 1: 'Active', 2: 'Partially Inactive', 3: 'Inactive' };
const rowStyle = (r: AdminPersonsViewModel): Record<string, string> | undefined =>
  r.isClient === 2 ? { 'background-color': 'orange', color: 'white' } : r.isClient === 3 ? { 'background-color': 'red', color: 'white' } : undefined;

/** Persons.razor ("/persons"): every client with the last digits of their cards and a status select (Active / Partially Inactive / Inactive). */
export default function Persons() {
  useAdminNav('persons');
  // the server searches, filters, sorts and pages (a real-time table: read live)
  const grid = useServerGrid<AdminPersonsViewModel>({ path: 'Person/persons', get, what: 'Loading the persons' });
  const [error, setError] = useState('');
  const { isAdmin } = useAdminSession();
  // "Reset Password": an administrator types a new password for a client
  const [pwRow, setPwRow] = useState<AdminPersonsViewModel | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwDone, setPwDone] = useState('');
  const closePw = () => { setPwRow(null); setPw(''); setPw2(''); setPwError(''); };
  const savePw = async () => {
    if (!pwRow) return;
    if (!isStrongPassword(pw)) { setPwError(PASSWORD_RULE_MESSAGE); return; }
    if (pw !== pw2) { setPwError('Passwords do not match!'); return; }
    setPwBusy(true); setPwError('');
    try {
      const r = await send('POST', 'Person/reset/client/password', { personId: pwRow.id, newPassword: pw });
      if (!r.ok) throw new Error(r.status === 403 ? 'Only an administrator can reset a client password.' : r.status === 404 ? 'This client was not found.' : responseError(r, 'Resetting the password'));
      setPwDone(`The password of ${str(pwRow.name)} was changed.`);
      closePw();
    } catch (e) {
      setPwError(e instanceof Error ? e.message : errorText(e, 'Resetting the password'));
    } finally { setPwBusy(false); }
  };

  /** Posts the whole row on change like the Blazor page; a refused change puts the old status back and says so. A list sorted / filtered by status is asked again after an accepted change, so the row moves as it always did. */
  const changeStatus = async (row: AdminPersonsViewModel, status: number) => {
    const before = row.isClient;
    grid.patchRows((a) => a.map((x) => (x.id === row.id ? { ...x, isClient: status } : x)));
    try {
      const r = await send('POST', 'Person/update/persons', { ...row, isClient: status });
      if (!r.ok) throw new Error(responseError(r, 'Changing the status'));
      const q = grid.query;
      if (q?.sort?.key === 'status' || q?.sort?.key === 'isClient' || (q?.filters['status'] ?? '').trim() !== '' || (q?.filters['isClient'] ?? '').trim() !== '') void grid.reload();
    } catch (e) {
      console.error(e);
      grid.patchRows((a) => a.map((x) => (x.id === row.id ? { ...x, isClient: before } : x)));
      setError(e instanceof Error && e.message.includes('failed') ? e.message : errorText(e, 'Changing the status'));
    }
  };

  const columns: Column<AdminPersonsViewModel>[] = [
    { key: 'name', caption: 'Name', width: '5%', ...cell, render: (r) => str(r.name) },
    { key: 'last4Digits', caption: 'Last4Digits', width: '5%', ...cell, render: (r) => str(r.last4Digits) },
    { key: 'email', caption: 'Email', width: '15%', ...cell, render: (r) => str(r.email) },
    {
      key: 'status', caption: 'Status', ...cell,
      render: (r) => <Chip tone={r.isClient === 1 ? 'green' : r.isClient === 2 ? 'amber' : r.isClient === 3 ? 'red' : 'neutral'}>{STATUS_TEXT[r.isClient] ?? str(r.isClient)}</Chip>,
    },
    {
      key: 'isClient', caption: 'Action', width: '10%', ...cell, stickyRight: true, searchable: false,
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu label={`Actions for ${str(r.name)}`} items={[
            ...[1, 2, 3].map((v): ActionItem => ({
              label: `Set ${STATUS_TEXT[v]}`, icon: v === 1 ? 'fa-check-circle' : v === 2 ? 'fa-adjust' : 'fa-ban', checked: r.isClient === v, disabled: r.isClient === v, onSelect: () => void changeStatus(r, v),
            })),
            ...(isAdmin ? [{ label: 'Reset Password', icon: 'fa-key', onSelect: () => { setPwDone(''); setPwRow(r); } } as ActionItem] : []),
          ]} />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Persons" subtitle="Clients and the status of their accounts." />
      {pwDone && <Notice tone="success" onClose={() => setPwDone('')}>{pwDone}</Notice>}
      <ErrorBanner message={error || grid.error} onClose={() => { setError(''); grid.setError(''); }} />
      <TopProgress active={grid.loading} />
      <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.id} rowImportantStyle={rowStyle} defaultPageSize={10}
        loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
      <Modal open={pwRow !== null} title={`Reset password: ${str(pwRow?.name)}`} size="sm" onClose={closePw}
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={closePw} disabled={pwBusy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void savePw()} disabled={pwBusy}>Change Password</button>
          </>
        )}>
        <Field label="New Password" htmlFor="client-new-pw"><PasswordInput id="client-new-pw" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Confirm Password" htmlFor="client-new-pw2" hint={PASSWORD_RULE_MESSAGE} error={pwError}>
          <PasswordInput id="client-new-pw2" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
        </Field>
      </Modal>
    </>
  );
}
