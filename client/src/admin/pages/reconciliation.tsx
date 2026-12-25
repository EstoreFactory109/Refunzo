import { useState } from 'react';
import { formatDate } from '../../lib/format';
import ReconciliationPage, { col, type ReconConfig, type ReconRow } from './ReconciliationPage';
import { adminApi, adminApiUrl } from '../api';
import type { Column } from '../../components/DataGrid';

const date = (iso: string | null | undefined) => (iso ? formatDate(iso, 'dd-MMM-yyyy') : '');

/** The six pages that share ReconciliationPage; the columns are the ones each Blazor page listed (widths included). */
const inventory = (nav: ReconConfig['nav'], title: string, controller: string, idKey: string): ReconConfig => ({
  nav, title, controller, idKey,
  columns: [
    col.text('fnSKU', 'Fn SKU', '8%'), col.text('asin', 'ASIN', '8%'), col.date('dateAndTime', 'Date', '8%', date), col.text('referenceId', 'Reference', '8%'),
    col.text('reason', 'Reason', '3%'), col.text('disposition', 'Disposition', '8%'), col.num('discrepancy', 'Discrepancy', '5%'),
    col.money('expectedAmount', 'Expected Amount', '8%'), col.num('currency', 'Currency', '5%'),
  ],
});

export const LOST: ReconConfig = {
  nav: 'lost', title: 'Lost Inventory Reconciliation', controller: 'LostInventory', idKey: 'lostInventoryId',
  columns: [
    col.text('fnSKU', 'Fn SKU', '6%'), col.text('asin', 'ASIN', '8%'), col.num('lost', 'Lost', '8%'), col.num('found', 'Found', '8%'), col.num('reimbursed', 'Reimbursed Qty', '8%'),
    col.num('discrepancy', 'Discrepancy', '8%'), col.money('expectedAmount', 'Expected Amount', '8%'), col.num('currency', 'Currency', '5%'),
  ],
};
export const DISPOSED = inventory('disposed', 'Disposed Inventory Reconciliation', 'DisposedInventory', 'disposedInventoryId');
export const MISSING = inventory('missing', 'Missing Inventory Reconciliation', 'MissingInventory', 'missingInventoryId');
export const DAMAGED = inventory('damaged', 'Damaged Inventory Reconciliation', 'DamagedInventory', 'damagedInventoryId');
export const UNDERPAID: ReconConfig = {
  nav: 'underpaid', title: 'Underpaid Reimbursements Reconciliation', controller: 'Underpaid', idKey: 'underpaidId',
  columns: [
    col.text('fnSKU', 'Fn SKU', '8%'), col.date('reimbursedDate', 'Date', '8%', date), col.text('reimbursementId', 'Reimbursement Id', '8%'), col.text('reason', 'Reason', '8%'),
    col.num('amountPerUnit', 'Amount Per Unit', '8%'), col.num('amountActual', 'Actual', '8%'), col.num('reimbursedUnits', 'Units', '8%'),
    col.money('expectedAmount', 'Expected Amount', '8%'), col.num('currency', 'Currency', '4%'),
  ],
};
export const FEES: ReconConfig = {
  nav: 'fees', title: 'Fees Reconciliation', controller: 'Fees', idKey: 'feesId',
  columns: [
    col.text('fnSKU', 'Fn SKU', '8%'), col.text('asin', 'ASIN', '8%'), col.num('quantity', 'Quantity', '8%'), col.num('chargedFee', 'Charged Fees', '8%'),
    col.num('actualFee', 'Fee Preview', '8%'), col.num('differenceInFees', 'Difference', '8%'), col.money('creditedAmount', 'Credited by Amazon', '8%'), col.money('expectedAmount', 'Expected Amount', '8%'),
  ],
};

/** The claim types whose seller sent photos (the list shows OTHER_CLAIM_LABEL's words). */
const REMOVAL_PROBLEM_LABELS = ['Removal damaged', 'Removal graded wrong'];
interface ClaimPhoto { id: string; fileName: string; contentType: string }

/** The seller's photos of a removal order that came back damaged or wrongly graded, asked for when the button is clicked (not with every page). */
function ClaimPhotos({ id }: { id: string }) {
  const [photos, setPhotos] = useState<ClaimPhoto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    try { setPhotos((await adminApi.get<ClaimPhoto[]>(`OtherClaims/photos/${id}`)) ?? []); } catch { setFailed(true); }
  };
  if (photos === null) {
    return (
      <>
        <button type="button" className="btn btn-link btn-sm p-0" aria-label={`Show the photos of ${id}`} onClick={() => void load()}>Photos</button>
        {failed && <small className="text-danger"> could not be loaded</small>}
      </>
    );
  }
  if (photos.length === 0) return <small className="ui-dim">No photos</small>;
  return <>{photos.map((f) => <div key={f.id}><a href={adminApiUrl(`OtherClaims/photo/${f.id}`)} target="_blank" rel="noreferrer">{f.fileName}</a></div>)}</>;
}

export const OTHER: ReconConfig = {
  nav: 'otherclaims', title: 'Returns, Removals & Storage Reconciliation', controller: 'OtherClaims', idKey: 'otherClaimId',
  columns: [
    col.text('claimType', 'Type', '7%'), col.text('fnSKU', 'Fn SKU', '7%'), col.text('sku', 'SKU', '7%'), col.text('orderId', 'Order / Month', '8%'),
    col.date('eventDate', 'Date', '7%', date), col.num('units', 'Units', '4%'), col.num('unitValue', 'Per Unit', '5%'), col.text('details', 'Details', '12%'),
    col.money('expectedAmount', 'Expected Amount', '7%'), col.num('currency', 'Currency', '4%'),
  ],
  trailing: [{
    key: 'photos', caption: 'Photos', width: '6%', headerClass: 'grid-cell-class', sortable: false, filterable: false, searchable: false,
    render: (r) => (REMOVAL_PROBLEM_LABELS.includes(String(r.claimType)) ? <ClaimPhotos id={String(r.otherClaimId)} /> : null),
  }],
};

export const LostInventory = () => <ReconciliationPage config={LOST} />;
export const DisposedInventory = () => <ReconciliationPage config={DISPOSED} />;
export const MissingInventory = () => <ReconciliationPage config={MISSING} />;
export const DamagedInventory = () => <ReconciliationPage config={DAMAGED} />;
export const UnderpaidReimbursements = () => <ReconciliationPage config={UNDERPAID} />;
export const Fees = () => <ReconciliationPage config={FEES} />;
export const OtherClaims = () => <ReconciliationPage config={OTHER} />;

// ------------------------------------------------------------------ shipments (the same page with links, a composite key and file downloads)

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const sellerUrl = (r: ReconRow) => str(r.sellerCentralUrl);
interface FileRef { fileName: string | null; fileGuid: string | null }
const files = (key: string, caption: string): Column<ReconRow> => ({
  key, caption, width: '7%', headerClass: 'grid-cell-class',
  render: (r) => <>{(r[key] as FileRef[]).map((f) => <a key={f.fileGuid} href={adminApiUrl(`Shipment/download/file/${f.fileGuid}`)}>{f.fileName} </a>)}</>,
});

export const SHIPMENTS: ReconConfig = {
  nav: 'shipment', title: 'Shipment Reconciliation', controller: 'Shipment', idKey: 'shipmentId', tailWidth: '10%', caseIdLeft: true,
  note: 'Tick Eligible once the shipment shows "Eligible for investigation" on its Contents tab in Seller Central: the claim opens that day (otherwise 14 days after receipt). Amazon accepts one claim per shipment: include every product short in it.',
  eligible: true,
  // ShipmentId is not unique across clients: rows are keyed by merchant + shipment, and the merchant travels with every change
  rowKey: (r) => `${str(r.personTokenId)}|${str(r.shipmentId)}`,
  scope: (r) => str(r.personTokenId),
  caseLink: (r) => (r.caseId ? `${sellerUrl(r)}/cu/case-dashboard/view-case?ref=sc_cd_lobby_vc_v3&ie=UTF&caseID=${str(r.caseId)}` : null),
  columns: [
    {
      key: 'shipmentId', caption: 'Shipment Id', width: '6%', headerClass: 'grid-cell-class',
      render: (r) => <a target="_blank" rel="noreferrer" href={`${sellerUrl(r)}/fba/inbound-shipment/summary/${str(r.shipmentId)}/shipmentEvents`}>{str(r.shipmentId)}</a>,
    },
    col.num('shippedQuantity', 'Shipped', '10%'), col.num('locatedQuantity', 'Located', '10%'), col.num('discrepancyQuantity', 'Discrepancy', '10%'),
    col.money('expectedAmount', 'Expected', '10%'), col.num('currency', 'Currency', '5%'),
  ],
  trailing: [files('invoiceFiles', 'Download Invoices'), files('bolFiles', 'Download BOL')],
};
export const Shipments = () => <ReconciliationPage config={SHIPMENTS} />;
