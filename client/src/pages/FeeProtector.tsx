import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { DataGrid, type Column } from '../components/DataGrid';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { useActiveNav } from '../components/AuthLayout';
import { useSession } from '../state/session';
import { formatN0, formatN2, str } from '../lib/format';
import { errorText, responseError } from '../lib/errors';
import { ErrorBanner } from '../components/ErrorBanner';
import type { FeeProtectorUploadViewModel, FeeProtectorViewModel, PersonTokenViewModel } from '../types/wire';
import { readAsText } from './shipments/files';
import { highlightTone } from '../lib/highlight';
import { useServerGrid, type ServerPage } from '../lib/useServerGrid';
import { ActionMenu } from '../ui/ActionMenu';
import { FileDrop } from '../ui/FileDrop';
import { ItemImage } from '../ui/ItemImage';
import { Notice } from '../ui/Notice';
import { CopyButton } from '../ui/CopyButton';
import { Skeleton } from '../ui/Skeleton';
import { PageHeader } from '../ui/PageHeader';
import { SearchableSelect } from '../ui/SearchableSelect';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';
import { TokenSelect } from '../ui/TokenSelect';

const ZERO = '00000000-0000-0000-0000-000000000000';
/** FeeProtectorType.Actual.ToString() */
const ACTUAL = 'Actual';
const CATEGORIES = ['Apparel', 'Other'];
const n2 = (v: number | null) => (v === null ? '' : formatN2(v));
const nullable = (v: number | null) => (v === null ? '' : String(v));

/** Math.Round(x): .NET rounds half to even (and keeps the sign of a negative zero, which "N0" prints as "-0"). */
function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : r;
}

/** the answer of the paged list: the page's rows plus `related` (see server/src/grids/specs/customer.ts relatedFeeRows) */
type FeePage = ServerPage<FeeProtectorViewModel> & { related: FeeProtectorViewModel[]; summary: Summary };
const pairKey = (r: FeeProtectorViewModel) => JSON.stringify([r.fnSKU, r.asin]);

/** The Amazon marketplace of each region code (a product's page, to check the dimensions Amazon shows against the ones on file). */
const AMAZON_DOMAIN: Record<string, string> = {
  USA: 'www.amazon.com', GBR: 'www.amazon.co.uk', DEU: 'www.amazon.de', FRA: 'www.amazon.fr', ITA: 'www.amazon.it', ESP: 'www.amazon.es', CAN: 'www.amazon.ca',
  AUS: 'www.amazon.com.au', IND: 'www.amazon.in', JPN: 'www.amazon.co.jp', MEX: 'www.amazon.com.mx', BRA: 'www.amazon.com.br', NLD: 'www.amazon.nl', SWE: 'www.amazon.se',
  POL: 'www.amazon.pl', TUR: 'www.amazon.com.tr', ARE: 'www.amazon.ae', SAU: 'www.amazon.sa', EGY: 'www.amazon.eg', SGP: 'www.amazon.sg', BEL: 'www.amazon.com.be', ZAF: 'www.amazon.co.za',
};
const UNIT_SHORT: Record<string, string> = { inches: 'in', inch: 'in', centimeters: 'cm', centimetres: 'cm', pounds: 'lb', pound: 'lb', ounces: 'oz', ounce: 'oz', grams: 'g', gram: 'g', kilograms: 'kg', kilogram: 'kg', millimeters: 'mm' };
const unit = (u: string | null) => (u ? (UNIT_SHORT[u.toLowerCase()] ?? u) : '');

/** What sits behind the page (see server relatedFeeRows): the products after the seller select, before search and filters. */
interface Summary { products: number; withActual: number; overcharged: number; moneyLostByCurrency: Record<string, number> }

const actualRowOf = (rows: FeeProtectorViewModel[], fnSKU: string | null, asin: string | null) =>
  rows.find((r) => r.fnSKU === fnSKU && r.asin === asin && r.feeType === ACTUAL);

/** The four numbers above the table: how many products, how many already have actual dimensions, how many are overcharged and the money lost (a separate total per currency). */
function SummaryStrip({ summary, loading }: { summary: Summary | undefined; loading: boolean }) {
  const money = Object.entries(summary?.moneyLostByCurrency ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const tile = (label: string, value: React.ReactNode, hint?: string) => (
    <div className="ui-fee-tile" title={hint}>
      <span className="ui-fee-tile-label">{label}</span>
      <span className="ui-fee-tile-value">{loading || !summary ? <Skeleton width="60px" large /> : value}</span>
    </div>
  );
  return (
    <div className="ui-fee-summary" aria-label="Summary for the selected seller account">
      {tile('Products', summary?.products.toLocaleString('en-US'), 'For the seller account selected below')}
      {tile('With actual dimensions', summary?.withActual.toLocaleString('en-US'), 'Products where you have entered your real size and weight')}
      {tile('Overcharged', summary?.overcharged.toLocaleString('en-US'), 'Products where Amazon charges more than your actual size would cost, and that have sales')}
      {tile('Money lost', money.length === 0 ? <span className="ui-dim">0</span> : money.map(([cur, v]) => <span key={cur} className="ui-fee-money">{formatN0(roundHalfEven(v))}<small>{cur || '-'}</small></span>), 'Potential refund, per currency')}
    </div>
  );
}

export default function FeeProtector() {
  useActiveNav('fees');
  const session = useSession();
  const gate = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [busy, setBusy] = useState(false);
  const [currentToken, setCurrentToken] = useState(ZERO);
  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  /**
   * What the page knows about: the rows of the current page plus every row that shares their fnSKU + ASIN (the answer's `related`: the Actual row shown beside an Amazon row,
   * the one edit mode copies, and what Save posts), with the user's unsaved edits on top. The server searches, filters, sorts and pages the list, so only a page travels.
   */
  const [all, setAll] = useState<FeeProtectorViewModel[]>([]);
  const [isEditing, setIsEditing] = useState<Record<string, boolean>>({});
  const [tab, setTab] = useState<'fee-protector' | 'bulk-upload'>('fee-protector');

  const [error, setError] = useState('');
  const [uploadMessage, setUploadMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  const grid = useServerGrid<FeeProtectorViewModel, FeePage>({ path: 'fee/fees/grid', get: api.get, params: { token: currentToken === ZERO ? undefined : currentToken }, enabled: gate, what: 'Loading the fee grid' });
  /** the current page is asked for again; true when it arrived */
  const loadGridAgain = (): Promise<boolean> => grid.reload();

  // a new answer replaces what the page knows - except the pairs being edited right now, whose rows (typed values, the copied Actual row) stay as the user left them
  const editingRef = useRef(isEditing);
  editingRef.current = isEditing;
  useEffect(() => {
    const d = grid.data;
    if (!d) return;
    const seen = new Set<string>();
    const incoming = [...d.related, ...d.rows].filter((r) => (seen.has(r.feeProtectorId) ? false : (seen.add(r.feeProtectorId), true)));
    setAll((prev) => {
      const editingIds = new Set(Object.keys(editingRef.current).filter((id) => editingRef.current[id]));
      if (editingIds.size === 0) return incoming;
      const pairs = new Set(prev.filter((r) => editingIds.has(r.feeProtectorId)).map(pairKey));
      const kept = prev.filter((r) => pairs.has(pairKey(r)));
      return [...incoming.filter((r) => !pairs.has(pairKey(r))), ...kept];
    });
  }, [grid.data]);

  useEffect(() => {
    // nothing is requested before the session gate passes
    if (!gate) return;
    void api.get<PersonTokenViewModel[]>('Authentication/person/tokens')
      .then((tokens) => setPersonTokens([{ id: ZERO, region: 'ALL', sellerPartnerId: '', sellerName: 'ALL', isInError: false }, ...(tokens ?? [])]))
      .catch((e) => setError(errorText(e, 'Loading the seller accounts')));
  }, [gate]);

  const update = (id: string, patch: Partial<FeeProtectorViewModel>) =>
    setAll((rows) => rows.map((r) => (r.feeProtectorId === id ? { ...r, ...patch } : r)));

  /** The row is recoloured right away; a refused change shows the message and reloads the grid. */
  const onRowStylingUpdated = async (feeProtectorId: string, color: number) => {
    setError('');
    update(feeProtectorId, { highlightColor: color });
    let failure = '';
    try {
      const r = await api.send('POST', `fee/highlight/${feeProtectorId}/${color}`, {});
      if (!r.ok) failure = responseError(r, 'Changing the colour');
    } catch (e) {
      failure = errorText(e, 'Changing the colour');
    }
    if (failure !== '') {
      await loadGridAgain();
      setError(failure);
    } else if (grid.query?.sort?.key === 'HighlightColor' || (grid.query?.filters['HighlightColor'] ?? '').trim() !== '') void loadGridAgain(); // a grid ordered / narrowed by colour: the row moves, as it always did
  };

  const onEditClicked = (feeProtectorId: string, fnSKU: string | null, asin: string | null) => {
    setIsEditing((e) => ({ ...e, [feeProtectorId]: true }));
    // the actual-dimension inputs may sit off screen to the right of the pinned Item column: bring them into view
    setTimeout(() => document.querySelector<HTMLElement>(`input[data-fee-id="${feeProtectorId}"]`)?.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: 'smooth' }), 60);
    const origRow = all.find((r) => r.feeProtectorId === feeProtectorId);
    if (origRow && !actualRowOf(all, fnSKU, asin)) {
      const otherRow: FeeProtectorViewModel = {
        feeProtectorId: crypto.randomUUID(), region: null, personTokenId: ZERO, base64ImageUrl: origRow.base64ImageUrl, title: origRow.title, sku: null,
        fnSKU: origRow.fnSKU, asin: origRow.asin, feeType: ACTUAL, category: origRow.category, longest: origRow.longest, median: origRow.median,
        shortest: origRow.shortest, dimensionUnits: origRow.dimensionUnits, weight: origRow.weight, weightUnits: origRow.weightUnits, cost: origRow.cost,
        currency: origRow.currency, unitsSold: origRow.unitsSold, moneyLost: origRow.moneyLost, highlightColor: 0,
      };
      setAll((rows) => [...rows, otherRow]);
    }
  };

  const onSaveClicked = async (feeProtectorId: string, fnSKU: string | null, asin: string | null) => {
    setError('');
    setIsEditing((e) => ({ ...e, [feeProtectorId]: false }));
    let failure = '';
    setBusy(true);
    try {
      const viewModels = all.filter((r) => r.fnSKU === fnSKU && r.asin === asin);
      const r = await api.send('POST', 'fee/save/actual/row', viewModels);
      if (!r.ok) failure = responseError(r, 'Saving the dimensions');
    } catch (e) {
      failure = errorText(e, 'Saving the dimensions');
    } finally {
      setBusy(false);
    }
    await loadGridAgain();
    if (failure !== '') setError(failure);
  };

  const onCancelClicked = async (feeProtectorId: string) => {
    setIsEditing((e) => ({ ...e, [feeProtectorId]: false }));
    await loadGridAgain();
  };

  /** CSV upload: nothing is sent without a chosen file; the answer is checked and the result shown next to the upload box. */
  const onCSVFileUpload = async (files: File[]) => {
    setUploadMessage(null);
    if (files.length === 0) {
      setUploadMessage({ ok: false, text: 'Please choose a .csv file to upload.' });
      return;
    }
    setBusy(true);
    let failure = '';
    try {
      for (const file of files) {
        const viewModel: FeeProtectorUploadViewModel = { csvFile: await readAsText(file) };
        const r = await api.send('POST', 'Fee/upload/template', viewModel);
        if (!r.ok) {
          failure = responseError(r, `Uploading ${file.name}`);
          break;
        }
      }
    } catch (e) {
      failure = errorText(e, 'Uploading the file');
    } finally {
      setBusy(false);
      setFileInputKey((k) => k + 1); // the same file can be chosen again
    }
    if (failure !== '') {
      setUploadMessage({ ok: false, text: failure });
      return;
    }
    if (await loadGridAgain()) setUploadMessage({ ok: true, text: 'The file was uploaded.' });
  };

  const editing = (id: string) => isEditing[id] === true;
  // the page's rows in the server's order, as the page knows them now (a typed category, a new colour)
  const byId = new Map(all.map((r) => [r.feeProtectorId, r]));
  const gridData = grid.rows.map((r) => byId.get(r.feeProtectorId) ?? r);

  /** a number with its unit in small type beside it (the unit differs from product to product: inches or centimetres, pounds or grams) */
  const withUnit = (value: number | null, u: string | null) => (value === null ? <span className="ui-dim">-</span> : <span className="ui-val">{n2(value)}{unit(u) && <small>{unit(u)}</small>}</span>);
  const none = <span className="ui-dim" title="No actual dimensions yet: click Edit to add them">-</span>;
  /** the input of one actual dimension while the row is being edited */
  const actualInput = (r: FeeProtectorViewModel, field: 'longest' | 'median' | 'shortest' | 'weight', label: string) => {
    const other = actualRowOf(all, r.fnSKU, r.asin);
    if (!other) return none;
    return (
      <input type="number" step="0.01" min="0" className="form-control form-control-sm ui-dim-input" aria-label={label} data-fee-id={r.feeProtectorId} value={nullable(other[field])}
        onChange={(e) => update(other.feeProtectorId, { [field]: e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? null : Number(e.target.value) })} />
    );
  };
  /** one column of the "Your actual dimensions" group: the saved value, or an input while the row is edited */
  const actualCol = (key: string, caption: string, field: 'longest' | 'median' | 'shortest' | 'weight'): Column<FeeProtectorViewModel> => ({
    key, caption, group: 'Your actual dimensions', sortable: false, filterable: false, cellClass: 'grid-cell-class-right ui-dimcell', headerClass: 'grid-cell-class-right ui-dimcell',
    render: (r) => {
      const other = actualRowOf(all, r.fnSKU, r.asin);
      if (editing(r.feeProtectorId)) return actualInput(r, field, `Actual ${field}`);
      return other ? withUnit(other[field], field === 'weight' ? r.weightUnits : r.dimensionUnits) : none;
    },
  });
  const amazonCol = (key: string, caption: string, field: 'longest' | 'median' | 'shortest' | 'weight'): Column<FeeProtectorViewModel> => ({
    key, caption, group: 'Amazon dimensions', sortable: false, filterable: false, cellClass: 'grid-cell-class-right ui-dimcell', headerClass: 'grid-cell-class-right ui-dimcell',
    render: (r) => withUnit(r[field], field === 'weight' ? r.weightUnits : r.dimensionUnits),
  });
  const copyable = (value: string | null, label: string, link?: string) => (
    <span className="ui-asin">
      {link && value ? <a href={link} target="_blank" rel="noopener noreferrer" title="Open the product page on Amazon">{value}</a> : <span>{value}</span>}
      {value && <CopyButton text={value} label={label} />}
    </span>
  );

  // The server searches, filters, sorts and pages (server/src/grids/specs/customer.ts, pinned to src/lib/gridSpecs/customer.ts by the golden file); these columns only say how a cell looks.
  const columns: Column<FeeProtectorViewModel>[] = [
    {
      key: 'Title', caption: 'Item', stickyLeft: true, cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => (
        <div className="ui-item">
          <ItemImage src={r.base64ImageUrl} size={56} />
          <span className="ui-item-title" title={r.title ?? undefined}>{r.title}</span>
        </div>
      ),
    },
    {
      key: 'Asin', caption: 'ASIN', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => { const d = AMAZON_DOMAIN[(r.region ?? '').toUpperCase()]; return copyable(r.asin, 'Copy ASIN', d && r.asin ? `https://${d}/dp/${encodeURIComponent(r.asin)}` : undefined); },
    },
    { key: 'FnSku', caption: 'FnSKU', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class', render: (r) => copyable(r.fnSKU, 'Copy FnSKU') },
    {
      key: 'Category', caption: 'Category', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class',
      render: (r) => (editing(r.feeProtectorId)
        ? <SearchableSelect ariaLabel="Category" value={r.category ?? ''} onChange={(v) => update(r.feeProtectorId, { category: v })} searchThreshold={5} options={CATEGORIES.map((cat) => ({ value: cat, label: cat }))} />
        : <span>{r.category}</span>),
    },
    { key: 'Region', caption: 'Region', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class', render: (r) => r.region ?? '' },
    { ...amazonCol('amzLongest', 'Longest', 'longest'), cellClass: 'grid-cell-class-right ui-dimcell ui-grp-start', headerClass: 'grid-cell-class-right ui-dimcell ui-grp-start' }, amazonCol('amzMedian', 'Median', 'median'), amazonCol('amzShortest', 'Shortest', 'shortest'), amazonCol('amzWeight', 'Weight', 'weight'),
    {
      // the column the list is sorted / filtered by for the Amazon fee (the filter also matches the dimension texts, as the old "Dimensions" column did)
      key: 'Cost', caption: 'FBA Cost', group: 'Amazon dimensions', cellClass: 'grid-cell-class-right ui-dimcell', headerClass: 'grid-cell-class-right ui-dimcell',
      render: (r) => <span className="ui-val ui-strong">{n2(r.cost)}{r.currency && <small>{r.currency}</small>}</span>,
    },
    { ...actualCol('actLongest', 'Longest', 'longest'), cellClass: 'grid-cell-class-right ui-dimcell ui-grp-start', headerClass: 'grid-cell-class-right ui-dimcell ui-grp-start' }, actualCol('actMedian', 'Median', 'median'), actualCol('actShortest', 'Shortest', 'shortest'), actualCol('actWeight', 'Weight', 'weight'),
    {
      key: 'actCost', caption: 'FBA Cost', group: 'Your actual dimensions', sortable: false, filterable: false, cellClass: 'grid-cell-class-right ui-dimcell', headerClass: 'grid-cell-class-right ui-dimcell',
      render: (r) => { const other = actualRowOf(all, r.fnSKU, r.asin); return other ? <span className="ui-val ui-strong" title={editing(r.feeProtectorId) ? 'Worked out again when you save' : undefined}>{n2(other.cost)}{other.currency && <small>{other.currency}</small>}</span> : none; },
    },
    { key: 'UnitsSold', caption: 'Sold Units', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class-right', render: (r) => <span className={r.unitsSold === 0 ? 'ui-dim' : 'ui-strong'}>{str(r.unitsSold)}</span> },
    {
      key: 'MoneyLost', caption: 'Money Lost', cellClass: 'grid-cell-class-right', headerClass: 'grid-cell-class-right',
      render: (r) => {
        const otherRow = actualRowOf(all, r.fnSKU, r.asin);
        if (!otherRow || r.unitsSold <= 0) return <span className="ui-dim" title="Needs your actual dimensions and at least one unit sold">N/A</span>;
        return <span className="ui-val ui-strong" title="(Amazon fee - actual fee) x units sold">{formatN0(roundHalfEven(otherRow.moneyLost))}{r.currency && <small>{r.currency}</small>}</span>;
      },
    },
    {
      key: 'HighlightColor', caption: 'Action', cellClass: 'grid-cell-class', headerClass: 'grid-cell-class', searchable: false, stickyRight: true,
      render: (r) => (
        <div className="ui-cell-actions">
          {editing(r.feeProtectorId) ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" aria-label="Save" onClick={() => void onSaveClicked(r.feeProtectorId, r.fnSKU, r.asin)}><i className="fa fa-save" aria-hidden="true" /> Save</button>
              <button type="button" className="btn btn-secondary btn-sm" aria-label="Cancel" onClick={() => void onCancelClicked(r.feeProtectorId)}><i className="fa fa-times" aria-hidden="true" /> Cancel</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary btn-sm" aria-label="Edit" title="Enter your actual dimensions" onClick={() => onEditClicked(r.feeProtectorId, r.fnSKU, r.asin)}><i className="fa fa-pen" aria-hidden="true" /> Edit</button>
              <ActionMenu items={[{ kind: 'colours', value: r.highlightColor, onChange: (v) => { void onRowStylingUpdated(r.feeProtectorId, v); } }]} />
            </>
          )}
        </div>
      ),
    },
  ];

  if (!gate) return <LogOff />;

  return (
    <>
      <PageHeader title="Fee Protector" subtitle="The dimensions Amazon charges you for, against your actual ones. Units sold count the last 90 days, the time Amazon allows to claim a fee back." />
      <SegmentedTabs idPrefix="fees" ariaLabel="Fee Protector sections" value={tab} onChange={(k) => setTab(k as 'fee-protector' | 'bulk-upload')}
        tabs={[{ key: 'fee-protector', label: 'Fee Protector' }, { key: 'bulk-upload', label: 'Bulk Upload' }]} />
      <ErrorBanner message={error || grid.error} />
      <TopProgress active={grid.loading || busy} />

      {/* kept mounted while the other tab is open: the grid keeps its filters, sort and page */}
      <TabPanel idPrefix="fees" tab="fee-protector" value={tab} keepMounted>
        <SummaryStrip summary={grid.data?.summary} loading={grid.data === null} />
        <Notice tone="info" static className="ui-fee-help">
          Money lost = (Amazon's fulfillment fee - the fee your actual size and weight should cost) x units sold in the last 90 days. The referral fee is not counted. Enter the size and weight of the item as packaged for Amazon. Click <b>Edit</b> on a product to enter its real dimensions, or use the <b>Bulk Upload</b> tab for many products at once.
        </Notice>
        <DataGrid columns={columns} data={gridData} rowKey={(r) => r.feeProtectorId} rowTone={(r) => highlightTone(r.highlightColor)}
          toolbar={<TokenSelect tokens={personTokens} value={currentToken} onChange={setCurrentToken} loading={grid.loading && personTokens.length === 0} />}
          loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
      </TabPanel>

      <TabPanel idPrefix="fees" tab="bulk-upload" value={tab}>
        <div className="ui-card ui-card-pad">
          <h3 className="ui-card-title">Upload Listing Dimensions</h3>
          <div className="ui-two-col">
            <div>
              <p className="ui-muted">Download the template to upload bulk dimensions</p>
              <a href={api.url('Fee/download/template')} className="btn btn-secondary"><i className="fa fa-download" aria-hidden="true" /> Download Template</a>
            </div>
            <div>
              <p className="ui-muted">Please upload filled .csv file to import bulk dimensions</p>
              <FileDrop label="Upload CSV file" accept=".csv" hint=".csv" inputKey={fileInputKey} onFiles={(files) => void onCSVFileUpload(Array.from(files ?? []))} />
              {uploadMessage && <Notice tone={uploadMessage.ok ? 'success' : 'error'} className="mt-2">{uploadMessage.text}</Notice>}
            </div>
          </div>
        </div>
        <div className="ui-card ui-card-pad">
          <h3 className="ui-card-title">How to use bulk upload?</h3>
          <ol className="ui-howto">
            <li>Download the template.</li>
            <li>Fill in the listing dimensions for your products.</li>
            <li>Upload the finished .csv file here; the grid refreshes when it is accepted.</li>
          </ol>
        </div>
      </TabPanel>
    </>
  );
}
