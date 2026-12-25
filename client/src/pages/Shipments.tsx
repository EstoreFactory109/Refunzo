import { useEffect, useState } from 'react';
import { SharedDateRangeField } from '../ui/SharedDateRangeField';
import { rangeParams, useDateRange } from '../state/dateRange';
import { api } from '../api/client';
import { DataGrid, type Column } from '../components/DataGrid';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { useActiveNav } from '../components/AuthLayout';
import { useSession } from '../state/session';
import { str } from '../lib/format';
import { errorText, responseError } from '../lib/errors';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { highlightTone } from '../lib/highlight';
import { useServerGrid } from '../lib/useServerGrid';
import { ActionMenu } from '../ui/ActionMenu';
import { FileDrop } from '../ui/FileDrop';
import { ItemImage } from '../ui/ItemImage';
import { Notice } from '../ui/Notice';
import { PageHeader } from '../ui/PageHeader';
import { SearchableSelect } from '../ui/SearchableSelect';
import { TokenSelect } from '../ui/TokenSelect';
import type {
  AllShipmentDetailViewModel, AllShipmentGridViewModel, PersonTokenViewModel, ShipmentAdjustRequestViewModel, ShipmentUploadViewModel, ShipmentUploadViewViewModel,
} from '../types/wire';
import { readAsBase64 } from './shipments/files';
import { RemovalOrders } from './shipments/RemovalOrders';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';

const ZERO = '00000000-0000-0000-0000-000000000000';
/** Separator for columns whose filter matches several fields (`a.Contains(x) || b.Contains(x)`): a user cannot type it, so a match never spans two fields. */
const SEP = '\u0000';
const sameGuid = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What the "Adjusted" lines of the detail grid show. The razor display templates assign AdjustedReceived / AdjustedDiscrepancy while rendering a row with an AdjustedShipped. */
function adjusted(d: AllShipmentDetailViewModel): { received: number | null; discrepancy: number | null } {
  if (d.adjustedShipped !== null) return { received: d.quantityReceived, discrepancy: d.adjustedShipped - d.quantityReceived };
  return { received: d.adjustedReceived, discrepancy: d.adjustedDiscrepancy };
}

const adjustRequest = (shipmentItemId: string, shippedQuantity: number, receivedQuantity: number): ShipmentAdjustRequestViewModel =>
  ({ personId: ZERO, shipmentItemId, region: '', shippedQuantity, receivedQuantity });

export default function Shipments() {
  useActiveNav('shipments');
  const session = useSession();
  const gate = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [isLoadingAdjust, setIsLoadingAdjust] = useState(false);
  const [isLoadingUpload, setIsLoadingUpload] = useState(false);
  const [currentToken, setCurrentToken] = useState(ZERO);
  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  const [detailAll, setDetailAll] = useState<AllShipmentDetailViewModel[]>([]);
  const [uploadedFiles, setUploadedFiles] = useState<ShipmentUploadViewViewModel[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [adjustShipmentId, setAdjustShipmentId] = useState('');
  const [uploadShipmentId, setUploadShipmentId] = useState('');
  const [uploadAllShipmentId, setUploadAllShipmentId] = useState(ZERO);
  const [documentType, setDocumentType] = useState(1);
  const [tab, setTab] = useState<'inbound' | 'removals'>('inbound');

  const [error, setError] = useState('');
  const [adjustError, setAdjustError] = useState('');
  const [uploadError, setUploadError] = useState('');
  /** bumped on every opening of a dialog: its grid starts again without filters / sort / page */
  const [adjustOpenCount, setAdjustOpenCount] = useState(0);
  /** changes after every opening and every upload: the file input starts empty again */
  const [uploadOpenCount, setUploadOpenCount] = useState(0);

  // The server searches, filters, sorts and pages the list (4,000+ shipments for a big seller): only the shown page travels. The seller select is a pre-filter it applies;
  // the grid's own search / filters / sort / page ride along. The seller list and the first page are asked for at once.
  const { range } = useDateRange();
  const grid = useServerGrid<AllShipmentGridViewModel>({ path: 'shipment/load/grid', get: api.get, params: { token: currentToken === ZERO ? undefined : currentToken, ...rangeParams(range) }, enabled: gate, what: 'Loading the shipments' });
  /** the current page is asked for again (after the Adjust dialog, an adjustment, a refused colour change) */
  const loadMainGrid = () => { grid.reload(); };

  useEffect(() => {
    // nothing is requested before the session gate passes
    if (!gate) return;
    void api.get<PersonTokenViewModel[]>('Authentication/person/tokens')
      .then((tokens) => setPersonTokens([{ id: ZERO, region: 'ALL', sellerPartnerId: '', sellerName: 'ALL', isInError: false }, ...(tokens ?? [])]))
      .catch((e) => setError(errorText(e, 'Loading the seller accounts')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate]);

  /** The row is recoloured right away; a refused change shows the message and reloads the page. A grid sorted / filtered by colour is asked again after the change, so rows move as they always did. */
  const onRowStylingUpdated = async (allShipmentId: string, color: number) => {
    setError('');
    grid.patchRows((rows) => rows.map((r) => (r.allShipmentId === allShipmentId ? { ...r, highlightColor: color } : r)));
    let failure = '';
    try {
      const r = await api.send('POST', `Shipment/highlight/${allShipmentId}/${color}`, {});
      if (!r.ok) failure = responseError(r, 'Changing the colour');
    } catch (e) {
      failure = errorText(e, 'Changing the colour');
    }
    if (failure !== '') {
      loadMainGrid();
      setError(failure);
    } else if (grid.query?.sort?.key === 'HighlightColor' || (grid.query?.filters['HighlightColor'] ?? '').trim() !== '') loadMainGrid();
  };

  const loadDetails = async (shipmentId: string) => {
    setIsLoadingAdjust(true);
    try {
      setDetailAll((await api.get<AllShipmentDetailViewModel[]>(`shipment/shipment/details/${shipmentId}`)) ?? []);
    } catch (e) {
      setAdjustError(errorText(e, 'Loading the shipment items'));
    } finally {
      setIsLoadingAdjust(false);
    }
  };

  const onAdjustClicked = async (shipmentId: string) => {
    setAdjustError('');
    setDetailAll([]);
    setAdjustOpenCount((n) => n + 1);
    setModalOpen(true);
    setAdjustShipmentId(shipmentId);
    await loadDetails(shipmentId);
  };

  const onUploadClicked = async (allShipmentId: string, shipmentId: string) => {
    setUploadError('');
    setUploadOpenCount((n) => n + 1);
    setUploadModalOpen(true);
    setUploadAllShipmentId(allShipmentId);
    setUploadShipmentId(shipmentId);
    setDocumentType(1);
    setUploadedFiles([]);
    setIsLoadingUpload(true);
    try {
      setUploadedFiles((await api.get<ShipmentUploadViewViewModel[]>(`Shipment/view/uploaded/files/${allShipmentId}`)) ?? []);
    } catch (e) {
      setUploadError(errorText(e, 'Loading the uploaded files'));
    } finally {
      setIsLoadingUpload(false);
    }
  };

  const close = async () => {
    setModalOpen(false);
    setAdjustError('');
    await loadMainGrid();
  };

  const uploadClose = () => {
    setUploadModalOpen(false);
    setUploadedFiles([]);
    setUploadError('');
  };

  /** POSTs the adjustments one by one (stops at the first failure, which is shown), then refreshes the detail grid and the main grid. */
  const postAdjustment = async (items: ShipmentAdjustRequestViewModel[]) => {
    setAdjustError('');
    setIsLoadingAdjust(true);
    try {
      for (const body of items) {
        const r = await api.send('POST', 'Shipment/item/store/adjustments', body);
        if (!r.ok) {
          setAdjustError(responseError(r, 'Saving the adjustment'));
          break;
        }
      }
    } catch (e) {
      setAdjustError(errorText(e, 'Saving the adjustment'));
    } finally {
      setIsLoadingAdjust(false);
    }
    await loadDetails(adjustShipmentId);
    await loadMainGrid();
  };

  const confirmIndividual = (shipmentItemId: string) => {
    const item = detailAll.find((d) => sameGuid(d.shipmentItemId, shipmentItemId));
    return postAdjustment(item ? [adjustRequest(shipmentItemId, item.quantityShipped, item.quantityReceived)] : []);
  };
  const adjustIndividual = async (shipmentItemId: string) => {
    const item = detailAll.find((d) => sameGuid(d.shipmentItemId, shipmentItemId));
    if (!item) return;
    if (item.adjustedShipped === null) {
      setAdjustError('Please enter the adjusted shipped quantity.');
      return;
    }
    await postAdjustment([adjustRequest(shipmentItemId, item.adjustedShipped, item.quantityReceived)]);
  };
  const confirmAll = () => postAdjustment(detailAll.map((d) => adjustRequest(d.shipmentItemId, d.quantityShipped, d.quantityReceived)));

  const onMultipleFileUpload = async (files: File[]) => {
    setUploadError('');
    setIsLoadingUpload(true);
    try {
      for (const file of files) {
        const body: ShipmentUploadViewModel = {
          id: ZERO, personId: ZERO, allShipmentId: uploadAllShipmentId, region: '', shipmentId: uploadShipmentId,
          documentType: documentType === 1 ? 'Invoices / Proof of Ownership' : documentType === 2 ? 'Proof of Delivery / Bill of Lading' : 'Unknown',
          originalFileName: file.name, documentData: await readAsBase64(file),
        };
        const r = await api.send('POST', 'Shipment/upload/file', body);
        if (!r.ok) {
          setUploadError(responseError(r, `Uploading ${file.name}`));
          break;
        }
        setUploadedFiles((await api.get<ShipmentUploadViewViewModel[]>(`Shipment/view/uploaded/files/${uploadAllShipmentId}`)) ?? []);
      }
    } catch (e) {
      setUploadError(errorText(e, 'Uploading the file'));
    } finally {
      setIsLoadingUpload(false);
      setUploadOpenCount((n) => n + 1);
    }
  };

  // The server searches, filters, sorts and pages (server/src/grids/specs/customer.ts, pinned to src/lib/gridSpecs/customer.ts by the golden file); these columns only say how a cell looks.
  const columns: Column<AllShipmentGridViewModel>[] = [
    { key: 'Region', caption: 'Region', width: '10%', headerClass: 'grid-cell-class', render: (r) => str(r.region) },
    { key: 'ShipmentName', caption: 'Name', width: '20%', headerClass: 'grid-cell-class', render: (r) => str(r.shipmentName) },
    {
      key: 'ShipmentId', caption: 'Shipment Id', width: '10%', headerClass: 'grid-cell-class',
      render: (r) => <a target="_blank" rel="noopener noreferrer" href={`${r.shipmentUrlDomain}/fba/inbound-shipment/summary/${r.shipmentId}/shipmentEvents`}>{r.shipmentId}</a>,
    },
    { key: 'CaseStatus', caption: 'Case Status', width: '10%', headerClass: 'grid-cell-class', render: (r) => str(r.caseStatus) },
    { key: 'ShippedQuantity', caption: 'Shipped Qty', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', render: (r) => str(r.shippedQuantity) },
    { key: 'ReceivedQuantity', caption: 'Received Qty', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', render: (r) => str(r.receivedQuantity) },
    { key: 'DiscrepancyQuantity', caption: 'Discrepancy Qty', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', render: (r) => str(r.discrepancyQuantity) },
    {
      key: 'HighlightColor', caption: 'Action', width: '10%', headerClass: 'grid-cell-class', searchable: false, stickyRight: true,
      render: (r) => (
        <div className="ui-cell-actions">
          <ActionMenu items={[
            { label: 'Adjust', icon: 'fa-sliders-h', onSelect: () => { void onAdjustClicked(r.shipmentId ?? ''); } },
            { label: 'Upload', icon: 'fa-upload', onSelect: () => { void onUploadClicked(r.allShipmentId, r.shipmentId ?? ''); } },
            { kind: 'divider' },
            { kind: 'colours', value: r.highlightColor, onChange: (v) => { void onRowStylingUpdated(r.allShipmentId, v); } },
          ]} />
        </div>
      ),
    },
  ];

  const setAdjustedShipped = (shipmentItemId: string, value: number | null) =>
    setDetailAll((rows) => rows.map((d) => (d.shipmentItemId === shipmentItemId ? { ...d, adjustedShipped: value } : d)));

  const detailColumns: Column<AllShipmentDetailViewModel>[] = [
    {
      key: 'ImageDataUrl', caption: 'Image', width: '10%', sortable: false, filterable: false, cellClass: 'grid-cell-class',
      render: (d) => <ItemImage src={d.imageDataUrl} />,
    },
    {
      key: 'Title', caption: 'Title', width: '40%', cellClass: 'grid-cell-class', value: (d) => d.title,
      text: (d) => [str(d.title), str(d.asin), str(d.fnSKU)].join(SEP),
      render: (d) => (
        <>
          <p>{d.title}</p>
          <p><b>ASIN:</b> {d.asin}</p>
          <p><b>Fn SKU:</b> {d.fnSKU}</p>
        </>
      ),
    },
    {
      key: 'QuantityShipped', caption: 'Shipped', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', value: (d) => d.quantityShipped,
      text: (d) => [str(d.quantityShipped), str(d.adjustedShipped)].join(SEP),
      render: (d) => (
        <>
          <p>{d.quantityShipped}</p>
          {d.adjustedShipped !== null && <><p><b>Adjusted:</b></p><p>{d.adjustedShipped}</p></>}
        </>
      ),
    },
    {
      key: 'QuantityReceived', caption: 'Received', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', value: (d) => d.quantityReceived,
      text: (d) => [str(d.quantityReceived), str(adjusted(d).received)].join(SEP),
      render: (d) => (
        <>
          <p>{d.quantityReceived}</p>
          {d.adjustedShipped !== null && <><p><b>&nbsp;</b></p><p>{adjusted(d).received}</p></>}
        </>
      ),
    },
    {
      key: 'Discrepancy', caption: 'Discrepancy', width: '10%', headerClass: 'grid-cell-class', cellClass: 'grid-cell-class-right', value: (d) => d.discrepancy,
      text: (d) => [str(d.discrepancy), str(adjusted(d).discrepancy)].join(SEP),
      render: (d) => (
        <>
          <p>{d.discrepancy}</p>
          {d.adjustedShipped !== null && <><p><b>&nbsp;</b></p><p>{adjusted(d).discrepancy}</p></>}
        </>
      ),
    },
    {
      key: 'ShipmentItemId', caption: 'Action', width: '20%', sortable: false, filterable: false, headerClass: 'grid-cell-class', cellClass: 'grid-cell-class',
      render: (d) => (
        <div className="ui-stack ui-detail-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void confirmIndividual(d.shipmentItemId)}>Confirm All Shipped</button>
          <input type="number" step={1} className="form-control form-control-sm" aria-label="Adjusted shipped quantity" placeholder="Adjusted quantity"
            value={d.adjustedShipped ?? ''}
            onChange={(e) => setAdjustedShipped(d.shipmentItemId, e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? null : Math.trunc(Number(e.target.value)))} />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void adjustIndividual(d.shipmentItemId)}>Adjust</button>
        </div>
      ),
    },
  ];

  if (!gate) return <LogOff />;

  return (
    <>
      <PageHeader title="All Shipments (CLOSED)" subtitle="Last 12 months" />
      <SegmentedTabs idPrefix="shipments" ariaLabel="Shipments sections" value={tab} onChange={(k) => setTab(k as 'inbound' | 'removals')}
        tabs={[{ key: 'inbound', label: 'Inbound shipments' }, { key: 'removals', label: 'Removal orders' }]} />
      <TabPanel idPrefix="shipments" tab="inbound" value={tab} keepMounted>
        <ErrorBanner message={error || grid.error} />
        <TopProgress active={grid.loading} />
        <DataGrid columns={columns} data={grid.rows} rowKey={(r) => r.allShipmentId} rowTone={(r) => highlightTone(r.highlightColor)}
          toolbar={<><SharedDateRangeField undated /><TokenSelect tokens={personTokens} value={currentToken} onChange={setCurrentToken} loading={grid.loading && personTokens.length === 0} /></>}
          loading={grid.loading && grid.data === null} server={{ total: grid.total, page: grid.page, onQuery: grid.onQuery }} />
      </TabPanel>
      <TabPanel idPrefix="shipments" tab="removals" value={tab}>
        <RemovalOrders personTokens={personTokens} />
      </TabPanel>

      <Modal open={modalOpen} size="xl" title="Adjust shipment" onClose={() => void close()}>
        <TopProgress active={isLoadingAdjust} />
        <ErrorBanner message={adjustError} />
        <div className="ui-adjust-head">
          <div>
            <p className="ui-adjust-id">Shipment ID: {adjustShipmentId}</p>
            <p className="ui-muted">Shipped in full? Confirm every item at once, or adjust the shipped quantity item by item.</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void confirmAll()}>Confirm All</button>
        </div>
        <div className="ui-detail">
          {/* fixed page size 2, no page-size selector (as the Blazor detail grid); a new key per opening resets filters / sort / page */}
          <DataGrid key={adjustOpenCount} columns={detailColumns} data={detailAll} rowKey={(d) => d.shipmentItemId} pageSizes={[2]} defaultPageSize={2} showPageSizes={false} loading={isLoadingAdjust} />
        </div>
      </Modal>

      <Modal open={uploadModalOpen} size="lg" title="Upload shipment document" onClose={uploadClose}>
        <p className="ui-adjust-id">Shipment ID: {uploadShipmentId}</p>
        <TopProgress active={isLoadingUpload} />
        <ErrorBanner message={uploadError} />
        <Notice tone="info" static>Note: Please upload the documents in PDF, PNG, JPEG or JPG format</Notice>
        <div className="ui-field">
          <span className="ui-label">Document type</span>
          <SearchableSelect ariaLabel="Document type" value={String(documentType)} onChange={(v) => setDocumentType(Number(v))} searchThreshold={5}
            options={[{ value: '1', label: 'Invoices / Proof of Ownership' }, { value: '2', label: 'Proof of Delivery / Bill of Lading' }]} />
        </div>
        <FileDrop label="Upload shipment document" multiple accept=".jpeg, .jpg, .png, .pdf" hint="PDF, PNG, JPEG or JPG" inputKey={uploadOpenCount}
          onFiles={(files) => void onMultipleFileUpload(Array.from(files ?? []))} />
        {uploadedFiles.length > 0 && (
          <>
            <h3 className="ui-card-title" style={{ marginTop: 20 }}>Uploaded files</h3>
            <ul className="ui-filelist">
              {uploadedFiles.map((upl) => (
                <li key={upl.shipmentUploadId}>
                  <i className="fa fa-file-alt" aria-hidden="true" />
                  <a href={api.url(`Shipment/download/file/${upl.shipmentUploadId}`)}>{(upl.originalFileName ?? '') + '(' + (upl.documentType ?? '') + ')'}</a>
                </li>
              ))}
            </ul>
          </>
        )}
      </Modal>
    </>
  );
}
