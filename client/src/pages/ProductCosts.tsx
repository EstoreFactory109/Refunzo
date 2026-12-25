import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { DataGrid, type Column } from '../components/DataGrid';
import { LogOff } from '../components/LogOff';
import { ErrorBanner } from '../components/ErrorBanner';
import { useActiveNav } from '../components/AuthLayout';
import { useSession } from '../state/session';
import { errorText, responseError } from '../lib/errors';
import type { PersonTokenViewModel } from '../types/wire';
import { readAsText } from './shipments/files';
import { FileDrop } from '../ui/FileDrop';
import { Notice } from '../ui/Notice';
import { PageHeader } from '../ui/PageHeader';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';
import { TokenSelect } from '../ui/TokenSelect';
import { TopProgress } from '../ui/TopProgress';

const ZERO = '00000000-0000-0000-0000-000000000000';

/** One product with the cost the seller entered (server/src/repositories/productCostsRepository.ts ProductCostRow). */
export interface ProductCostRow {
  personTokenId: string;
  region: string;
  sellerName: string;
  sku: string;
  fnSKU: string;
  asin: string;
  title: string;
  cost: number | null;
  currency: string;
  /** dangerous goods: null = not set */
  isHazmat: boolean | null;
}

/** A refused request: the server's own reason for a 400 (a bad cost, the CSV line that is wrong), else the usual message. */
function refusal(res: { status: number; text: string }, what: string): string {
  if (res.status === 400) {
    try {
      const title = (JSON.parse(res.text) as { title?: unknown } | null)?.title;
      if (typeof title === 'string' && title.trim() !== '') return `${what} failed: ${title}`;
    } catch { /* not JSON: the usual message */ }
  }
  return responseError(res, what);
}

const keyOf = (r: ProductCostRow) => `${r.personTokenId}|${r.sku}`;
/** What the box holds for a cost: the number as typed, '' for none. */
const asText = (v: number | null) => (v === null ? '' : String(v));

/**
 * Product costs: the seller's cost of each product. Since 31 March 2025 Amazon pays units lost or damaged before an order (inbound, warehouse,
 * disposed, missing) at this cost, so Refunzo values those claims at it; a product without a cost shows "Amazon's estimate" and no amount.
 */
export default function ProductCosts() {
  useActiveNav('costs');
  const session = useSession();
  const gate = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [rows, setRows] = useState<ProductCostRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [currentToken, setCurrentToken] = useState(ZERO);
  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  /** the costs typed but not saved yet, by product */
  const [typed, setTyped] = useState<Record<string, string>>({});
  /** the hazmat ticks changed but not saved yet, by product */
  const [hazmatTyped, setHazmatTyped] = useState<Record<string, boolean>>({});
  const [tab, setTab] = useState<'costs' | 'bulk-upload'>('costs');
  const [uploadMessage, setUploadMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    try {
      const list = await api.get<ProductCostRow[]>(`costs/list${currentToken === ZERO ? '' : `?token=${encodeURIComponent(currentToken)}`}`);
      setRows(list ?? []);
      return true;
    } catch (e) {
      setError(errorText(e, 'Loading your products'));
      return false;
    } finally {
      setLoading(false);
    }
  }, [currentToken]);

  useEffect(() => { if (gate) void load(); }, [gate, load]);
  useEffect(() => {
    if (!gate) return;
    void api.get<PersonTokenViewModel[]>('Authentication/person/tokens')
      .then((tokens) => setPersonTokens([{ id: ZERO, region: 'ALL', sellerPartnerId: '', sellerName: 'ALL', isInError: false }, ...(tokens ?? [])]))
      .catch((e) => setError(errorText(e, 'Loading the seller accounts')));
  }, [gate]);

  const costChanged = (r: ProductCostRow) => typed[keyOf(r)] !== undefined && typed[keyOf(r)] !== asText(r.cost);
  const hazmatChanged = (r: ProductCostRow) => hazmatTyped[keyOf(r)] !== undefined && hazmatTyped[keyOf(r)] !== (r.isHazmat === true);
  const changed = rows.filter((r) => costChanged(r) || hazmatChanged(r));
  const costText = (r: ProductCostRow) => (typed[keyOf(r)] ?? asText(r.cost)).trim();
  const invalid = changed.filter((r) => { const t = costText(r); return t !== '' && !(Number.isFinite(Number(t)) && Number(t) >= 0); });

  const onSave = async () => {
    setError(''); setSaved('');
    if (invalid.length > 0) { setError(`A cost must be a number of 0 or more (${invalid[0]!.sku}).`); return; }
    setBusy(true);
    try {
      const body = changed.map((r) => {
        const t = costText(r);
        return { personTokenId: r.personTokenId, sku: r.sku, cost: t === '' ? null : Number(t), ...(hazmatChanged(r) ? { isHazmat: hazmatTyped[keyOf(r)] } : {}) };
      });
      const res = await api.send('POST', 'costs/save', body);
      if (!res.ok) { setError(refusal(res, 'Saving the costs')); return; }
      setTyped({}); setHazmatTyped({});
      if (await load()) setSaved(`${body.length} product${body.length === 1 ? '' : 's'} saved. Claims are valued at them from the next daily update.`);
    } catch (e) {
      setError(errorText(e, 'Saving the costs'));
    } finally {
      setBusy(false);
    }
  };

  const onCSVFileUpload = async (files: File[]) => {
    setUploadMessage(null);
    if (files.length === 0) { setUploadMessage({ ok: false, text: 'Please choose a .csv file to upload.' }); return; }
    setBusy(true);
    let failure = '';
    let count = 0;
    try {
      for (const file of files) {
        const res = await api.send('POST', 'costs/upload/template', { csvFile: await readAsText(file) });
        if (!res.ok) { failure = refusal(res, `Uploading ${file.name}`); break; }
        count += (res.json() as { saved?: number } | null)?.saved ?? 0;
      }
    } catch (e) {
      failure = errorText(e, 'Uploading the file');
    } finally {
      setBusy(false);
      setFileInputKey((k) => k + 1);
    }
    if (failure !== '') { setUploadMessage({ ok: false, text: failure }); return; }
    if (await load()) setUploadMessage({ ok: true, text: `The file was uploaded: ${count} product${count === 1 ? '' : 's'} updated.` });
  };

  const withCost = rows.filter((r) => r.cost !== null).length;
  // Australian claims are valued at Amazon's estimated proceeds, so a missing cost there changes nothing
  const missing = rows.filter((r) => r.cost === null && r.region !== 'AUS').length;
  const columns: Column<ProductCostRow>[] = [
    { key: 'title', caption: 'Item', value: (r) => r.title, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class', render: (r) => <span className="ui-item-title" title={r.title}>{r.title || <span className="ui-dim">-</span>}</span> },
    { key: 'sku', caption: 'SKU', value: (r) => r.sku, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'asin', caption: 'ASIN', value: (r) => r.asin, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'fnSKU', caption: 'FnSKU', value: (r) => r.fnSKU, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    { key: 'region', caption: 'Region', value: (r) => r.region, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class' },
    {
      key: 'cost', caption: 'Your cost per unit', value: (r) => r.cost, searchable: false, cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class-right',
      render: (r) => (
        <span className="ui-val">
          <input type="number" step="0.01" min="0" inputMode="decimal" className="form-control form-control-sm ui-dim-input" aria-label={`Cost of ${r.sku}`}
            placeholder="Amazon's estimate" value={typed[keyOf(r)] ?? asText(r.cost)}
            onChange={(e) => setTyped((t) => ({ ...t, [keyOf(r)]: e.target.value }))} />
          {r.currency && <small>{r.currency}</small>}
        </span>
      ),
    },
    {
      key: 'isHazmat', caption: 'Hazmat', value: (r) => (r.isHazmat ? 'yes' : ''), searchable: false, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => (
        <input type="checkbox" className="form-check-input" aria-label={`${r.sku} is hazmat (dangerous goods)`}
          checked={hazmatTyped[keyOf(r)] ?? r.isHazmat === true} onChange={(e) => setHazmatTyped((t) => ({ ...t, [keyOf(r)]: e.target.checked }))} />
      ),
    },
  ];

  if (!gate) return <LogOff />;

  return (
    <>
      <PageHeader title="Product costs" subtitle="Your sourcing cost per unit. Amazon pays lost and damaged units at this cost." />
      <SegmentedTabs idPrefix="costs" ariaLabel="Product costs sections" value={tab} onChange={(k) => setTab(k as 'costs' | 'bulk-upload')}
        tabs={[{ key: 'costs', label: 'Product costs' }, { key: 'bulk-upload', label: 'Bulk Upload' }]} />
      <ErrorBanner message={error} />
      <TopProgress active={loading || busy} />

      <TabPanel idPrefix="costs" tab="costs" value={tab} keepMounted>
        <Notice tone="info" static className="ui-fee-help">
          Since 31 March 2025 Amazon reimburses units lost or damaged in its warehouses, in inbound shipments, disposed in error or missing at your
          <b> sourcing cost</b> (what the unit cost you, without shipping, handling or customs), not the sale price. Enter it for each product so
          your claims show the right amount. It is the same number as Amazon&apos;s <b>Manage Your Sourcing Cost</b> page in Seller Central.
          {rows.length > 0 && <> You have entered a cost for <b>{withCost}</b> of <b>{rows.length}</b> products.</>}
          {' '}Tick <b>Hazmat</b> for dangerous goods: Amazon charges them higher fulfillment fees, and fee overcharge claims use those rates.
        </Notice>
        {rows.some((r) => r.region === 'AUS') && (
          <Notice tone="info" static className="mb-2">
            <b>Australia:</b> Amazon.com.au pays lost and damaged units at <b>estimated proceeds</b> (the sale price minus referral and fulfilment
            fees), not at your cost. Claims for Australian products use Amazon&apos;s fee report for that, so costs entered for them are not used.
          </Notice>
        )}
        {missing > 0 && (
          <Notice tone="warning" static className="mb-2">
            <b>{missing}</b> product{missing === 1 ? ' has' : 's have'} no sourcing cost. Amazon pays its own estimate for
            {missing === 1 ? ' it' : ' them'}, so the expected payout of {missing === 1 ? 'its' : 'their'} claims is unknown and shows no amount.
          </Notice>
        )}
        {saved && <Notice tone="success" className="mb-2">{saved}</Notice>}
        <DataGrid columns={columns} data={rows} rowKey={keyOf} defaultPageSize={25}
          toolbar={(
            <div className="ui-cell-actions">
              <TokenSelect tokens={personTokens} value={currentToken} onChange={setCurrentToken} loading={personTokens.length === 0} />
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || changed.length === 0} onClick={() => void onSave()}>
                <i className="fa fa-save" aria-hidden="true" /> Save {changed.length > 0 ? `${changed.length} change${changed.length === 1 ? '' : 's'}` : 'costs'}
              </button>
            </div>
          )}
          loading={loading && rows.length === 0} emptyText="No products yet: they appear after the first daily update of your Amazon account." />
      </TabPanel>

      <TabPanel idPrefix="costs" tab="bulk-upload" value={tab}>
        <div className="ui-card ui-card-pad">
          <h3 className="ui-card-title">Upload product costs</h3>
          <div className="ui-two-col">
            <div>
              <p className="ui-muted">Download the list of your products</p>
              <a href={api.url('costs/download/template')} className="btn btn-secondary"><i className="fa fa-download" aria-hidden="true" /> Download Template</a>
            </div>
            <div>
              <p className="ui-muted">Upload it with the Cost column filled in</p>
              <FileDrop label="Upload CSV file" accept=".csv" hint=".csv" inputKey={fileInputKey} onFiles={(files) => void onCSVFileUpload(Array.from(files ?? []))} />
              {uploadMessage && <Notice tone={uploadMessage.ok ? 'success' : 'error'} className="mt-2">{uploadMessage.text}</Notice>}
            </div>
          </div>
        </div>
        <div className="ui-card ui-card-pad">
          <h3 className="ui-card-title">How to use bulk upload?</h3>
          <ol className="ui-howto">
            <li>Download the template: one line per product and seller account.</li>
            <li>Fill in the <b>Cost</b> column with your cost per unit, in the currency shown. Leave it blank to remove a cost.</li>
            <li>Upload the finished .csv file here; the list refreshes when it is accepted.</li>
          </ol>
        </div>
      </TabPanel>
    </>
  );
}
