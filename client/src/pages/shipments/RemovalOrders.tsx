import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { DataGrid, type Column } from '../../components/DataGrid';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Modal } from '../../components/Modal';
import { errorText, responseError } from '../../lib/errors';
import type { PersonTokenViewModel } from '../../types/wire';
import { FileDrop } from '../../ui/FileDrop';
import { Notice } from '../../ui/Notice';
import { readAsBase64 } from './files';
import { SearchableSelect } from '../../ui/SearchableSelect';
import { TokenSelect } from '../../ui/TokenSelect';
import { TopProgress } from '../../ui/TopProgress';

const ZERO = '00000000-0000-0000-0000-000000000000';

export type RemovalProblemType = 'damaged' | 'grading';

/** One problem the seller reported (server/src/repositories/removalProblemsRepository.ts RemovalProblem). Days are YYYY-MM-DD. */
export interface RemovalProblem { problemType: RemovalProblemType; units: number; receivedDate: string | null; note: string }

/** A stored photo (RemovalProblemPhoto). */
export interface RemovalProblemPhoto { id: string; fileName: string; contentType: string; uploadedOn: string | null }

/** The same limits as the server (PHOTO_MAX_BYTES, PHOTO_MAX_PER_LINE): checked here first so a big file is not sent for nothing. */
const PHOTO_MAX_MB = 10;
const PHOTO_MAX = 10;

/** A removal order line sent back to the seller (RemovalOrderRow). */
export interface RemovalOrderRow {
  personTokenId: string;
  region: string;
  sellerName: string;
  orderId: string;
  orderStatus: string;
  requestDate: string | null;
  lastUpdatedDate: string | null;
  sku: string;
  fnSku: string;
  shipped: number;
  currency: string;
  problems: RemovalProblem[];
  photos: RemovalProblemPhoto[];
}

const PROBLEM_LABEL: Record<RemovalProblemType, string> = { damaged: 'Arrived damaged', grading: 'Graded wrong' };
const keyOf = (r: RemovalOrderRow) => `${r.personTokenId}|${r.orderId}|${r.fnSku}`;

/** A refused request: the server's own reason for a 400, else the usual message. */
function refusal(res: { status: number; text: string }, what: string): string {
  if (res.status === 400) {
    try {
      const title = (JSON.parse(res.text) as { title?: unknown } | null)?.title;
      if (typeof title === 'string' && title.trim() !== '') return `${what} failed: ${title}`;
    } catch { /* not JSON: the usual message */ }
  }
  return responseError(res, what);
}

/**
 * The Removal orders tab of the Shipments page: removal orders Amazon shipped back to the seller. Amazon's report only says the units shipped,
 * not the state they arrived in, so the seller reports units that came back damaged or wrongly graded; each report becomes a claim.
 */
export function RemovalOrders({ personTokens }: { personTokens: PersonTokenViewModel[] }) {
  const [rows, setRows] = useState<RemovalOrderRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [currentToken, setCurrentToken] = useState(ZERO);
  const [open, setOpen] = useState<RemovalOrderRow | null>(null);
  const [form, setForm] = useState({ problemType: 'damaged' as RemovalProblemType, units: '', receivedDate: '', note: '' });
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [photoInputKey, setPhotoInputKey] = useState(0);

  const load = useCallback(async (): Promise<RemovalOrderRow[]> => {
    setLoading(true);
    try {
      const list = (await api.get<RemovalOrderRow[]>(`removals/list${currentToken === ZERO ? '' : `?token=${encodeURIComponent(currentToken)}`}`)) ?? [];
      setRows(list);
      return list;
    } catch (e) {
      setError(errorText(e, 'Loading the removal orders'));
      return [];
    } finally {
      setLoading(false);
    }
  }, [currentToken]);
  /** The list again, and the open dialog's row with it (its photos). */
  const reloadOpen = async (row: RemovalOrderRow) => {
    const list = await load();
    setOpen(list.find((r) => keyOf(r) === keyOf(row)) ?? row);
  };
  useEffect(() => { void load(); }, [load]);

  /** The form for one problem type, filled in with what was reported before. */
  const fill = (row: RemovalOrderRow, problemType: RemovalProblemType) => {
    const p = row.problems.find((x) => x.problemType === problemType);
    setForm({ problemType, units: p ? String(p.units) : '', receivedDate: p?.receivedDate ?? row.lastUpdatedDate ?? '', note: p?.note ?? '' });
  };
  const onReport = (row: RemovalOrderRow) => {
    setFormError('');
    setPhotoError('');
    setSaved('');
    setOpen(row);
    fill(row, 'damaged');
  };

  const onSubmit = async (remove = false) => {
    if (!open) return;
    setFormError('');
    const units = remove ? 0 : Number(form.units);
    if (!remove && (!Number.isInteger(units) || units < 1 || units > open.shipped)) { setFormError(`Enter the units, a whole number from 1 to ${open.shipped}.`); return; }
    setBusy(true);
    try {
      const res = await api.send('POST', 'removals/save', {
        personTokenId: open.personTokenId, orderId: open.orderId, fnSku: open.fnSku, problemType: form.problemType, units,
        receivedDate: form.receivedDate || null, note: form.note || null,
      });
      if (!res.ok) { setFormError(refusal(res, 'Saving the report')); return; }
      setOpen(null);
      setSaved(remove ? 'The report was removed.' : 'Thank you: the report was saved and its claim added to your reimbursements.');
      await load();
    } catch (e) {
      setFormError(errorText(e, 'Saving the report'));
    } finally {
      setBusy(false);
    }
  };

  const onPhotos = async (files: File[]) => {
    if (!open || files.length === 0) return;
    setPhotoError('');
    if (open.photos.length + files.length > PHOTO_MAX) { setPhotoError(`At most ${PHOTO_MAX} photos per order line.`); setPhotoInputKey((n) => n + 1); return; }
    const big = files.find((f) => f.size > PHOTO_MAX_MB * 1024 * 1024);
    if (big) { setPhotoError(`${big.name} is larger than ${PHOTO_MAX_MB} MB.`); setPhotoInputKey((n) => n + 1); return; }
    setUploading(true);
    try {
      for (const file of files) {
        const res = await api.send('POST', 'removals/photo', { personTokenId: open.personTokenId, orderId: open.orderId, fnSku: open.fnSku, fileName: file.name, data: await readAsBase64(file) });
        if (!res.ok) { setPhotoError(refusal(res, `Uploading ${file.name}`)); break; }
      }
      await reloadOpen(open);
    } catch (e) {
      setPhotoError(errorText(e, 'Uploading the photo'));
    } finally {
      setUploading(false);
      setPhotoInputKey((n) => n + 1);
    }
  };
  const onRemovePhoto = async (photo: RemovalProblemPhoto) => {
    if (!open) return;
    setPhotoError('');
    setUploading(true);
    try {
      const res = await api.send('POST', `removals/photo/${photo.id}/delete`);
      if (!res.ok) setPhotoError(refusal(res, `Removing ${photo.fileName}`));
      await reloadOpen(open);
    } catch (e) {
      setPhotoError(errorText(e, 'Removing the photo'));
    } finally {
      setUploading(false);
    }
  };

  const columns: Column<RemovalOrderRow>[] = [
    { key: 'orderId', caption: 'Order', value: (r) => r.orderId, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'region', caption: 'Region', value: (r) => r.region, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'sku', caption: 'SKU', value: (r) => r.sku, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'fnSku', caption: 'FnSKU', value: (r) => r.fnSku, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'requestDate', caption: 'Requested', value: (r) => r.requestDate ?? '', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'lastUpdatedDate', caption: 'Last update', value: (r) => r.lastUpdatedDate ?? '', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'shipped', caption: 'Shipped', value: (r) => r.shipped, searchable: false, cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class-right' },
    {
      key: 'problems', caption: 'Reported', value: (r) => r.problems.map((p) => PROBLEM_LABEL[p.problemType]).join(', '), cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => (r.problems.length === 0 && r.photos.length === 0 ? <span className="ui-dim">-</span> : (
        <>
          {r.problems.map((p) => <div key={p.problemType}>{PROBLEM_LABEL[p.problemType]}: {p.units}</div>)}
          {r.photos.length > 0 && <small className="ui-muted">{r.photos.length} photo{r.photos.length === 1 ? '' : 's'}</small>}
        </>
      )),
    },
    {
      key: 'action', caption: 'Action', sortable: false, filterable: false, searchable: false, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => (
        <button type="button" className="btn btn-secondary btn-sm" aria-label={`Report a problem with ${r.orderId} ${r.fnSku}`} onClick={() => onReport(r)}>
          Report a problem
        </button>
      ),
    },
  ];
  const reported = open?.problems.some((p) => p.problemType === form.problemType) === true;

  return (
    <>
      <Notice tone="info" static className="mb-2">
        Removal orders Amazon shipped back to you. If units arrived <b>damaged</b>, or not in the condition Amazon <b>graded</b> them
        (for example sent as sellable but unsellable), report them here and Refunzo adds a claim. Report within <b>60 days</b> of delivery
        (Australia: <b>120 days</b>) and add photos of the units, the box and the shipping label: Amazon asks for them.
      </Notice>
      <ErrorBanner message={error} />
      {saved && <Notice tone="success" className="mb-2">{saved}</Notice>}
      <TopProgress active={loading} />
      <DataGrid columns={columns} data={rows} rowKey={keyOf} defaultPageSize={25}
        toolbar={<TokenSelect tokens={personTokens} value={currentToken} onChange={setCurrentToken} loading={personTokens.length === 0} />}
        loading={loading && rows.length === 0} emptyText="No removal orders shipped back to you in the last 8 months." />

      <Modal open={open !== null} size="lg" title="Report a problem with a removal order" onClose={() => setOpen(null)}>
        {open && (
          <>
            <p className="ui-adjust-id">Order {open.orderId}, {open.sku || open.fnSku}: {open.shipped} unit{open.shipped === 1 ? '' : 's'} shipped</p>
            <ErrorBanner message={formError} />
            <div className="ui-field">
              <span className="ui-label">Problem</span>
              <SearchableSelect ariaLabel="Problem" value={form.problemType} searchThreshold={5} onChange={(v) => fill(open, v as RemovalProblemType)}
                options={[{ value: 'damaged', label: PROBLEM_LABEL.damaged }, { value: 'grading', label: PROBLEM_LABEL.grading }]} />
            </div>
            <label className="ui-field">
              <span className="ui-label">Units</span>
              <input type="number" min={1} max={open.shipped} step={1} className="form-control" aria-label="Units with the problem"
                value={form.units} onChange={(e) => setForm((f) => ({ ...f, units: e.target.value }))} />
            </label>
            <label className="ui-field">
              <span className="ui-label">Date received</span>
              <input type="date" className="form-control" aria-label="Date received" value={form.receivedDate}
                onChange={(e) => setForm((f) => ({ ...f, receivedDate: e.target.value }))} />
            </label>
            <label className="ui-field">
              <span className="ui-label">Note (optional)</span>
              <textarea className="form-control" aria-label="Note" maxLength={1000} rows={2} value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
            </label>
            <div className="ui-cell-actions">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onSubmit()}>Save report</button>
              {reported && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void onSubmit(true)}>Remove report</button>}
            </div>
            <h3 className="ui-card-title" style={{ marginTop: 20 }}>Photos</h3>
            <p className="ui-muted">Amazon asks for photos of the units, the box and the shipping label. JPEG, PNG or PDF, up to {PHOTO_MAX_MB} MB each, {PHOTO_MAX} per order line.</p>
            <TopProgress active={uploading} />
            <ErrorBanner message={photoError} />
            <FileDrop label="Upload photos" multiple accept=".jpeg, .jpg, .png, .pdf" hint={`JPEG, PNG or PDF, up to ${PHOTO_MAX_MB} MB`} inputKey={photoInputKey}
              onFiles={(files) => void onPhotos(Array.from(files ?? []))} />
            {open.photos.length > 0 && (
              <ul className="ui-filelist">
                {open.photos.map((f) => (
                  <li key={f.id}>
                    <i className={`fa ${f.contentType === 'application/pdf' ? 'fa-file-pdf' : 'fa-file-image'}`} aria-hidden="true" />
                    <a href={api.url(`removals/photo/${f.id}`)} target="_blank" rel="noopener noreferrer">{f.fileName}</a>
                    <button type="button" className="btn btn-link btn-sm" disabled={uploading} aria-label={`Remove ${f.fileName}`} onClick={() => void onRemovePhoto(f)}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
