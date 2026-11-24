import { and, eq, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { ArgumentNullError, NullReferenceError } from '../common/dotnetErrors.js';
import { CommonRepository } from '../db/commonRepository.js';
import { listingItems } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newListingItems, type ListingItems, type PersonTokens } from '../db/schema/entities.js';
import { newAllShipmentDetailViewModel, type AllShipmentDetailViewModel, type ListingItemResponseViewModel } from '../models/viewModels.js';
import { dbNum, rawRows, type RepoDeps } from './support.js';

/** ListingItemsDatabase */
export class ListingItemsRepository extends CommonRepository<ListingItems> {
  constructor(private readonly deps: RepoDeps) {
    super(deps.db, listingItems, tableMeta.listingItems, { now: deps.now });
  }

  /**
   * Upsert by FnSKU within the shipment. For every new FnSKU the main image is downloaded and stored under a random 32-hex name; the DB keeps
   * `imageupload/<guid><ext>`, served by the API under /app/imageupload. Images are fetched one at a time before anything is inserted, so a
   * failed download leaves the files already written and no rows.
   */
  async upsertListingItems(viewModel: ListingItemResponseViewModel, token: PersonTokens, shipmentId: string): Promise<void> {
    const insertItems: ListingItems[] = [];
    if (!viewModel?.summaries) throw new NullReferenceError();
    const fnSkus = viewModel.summaries.filter((s) => s != null).map((s) => s.fnSku);

    const listings = await this.get(
      (l) => l.isActive === true && l.shipmentId === shipmentId && fnSkus.includes(l.fnSKU) && guidEq(l.personId, token.personId),
      and(eq(listingItems.personId, token.personId.toLowerCase()), eq(listingItems.shipmentId, shipmentId), eq(listingItems.isActive, true)),
    );
    const updateItems: ListingItems[] = [];
    for (const summ of viewModel.summaries) {
      if (summ == null) continue;
      if (summ.status == null) throw new ArgumentNullError('values');
      const fields = {
        sku: viewModel.sku, asin: summ.asin, marketPlaceId: summ.marketplaceId, conditionType: summ.conditionType, productType: summ.productType,
        statuses: summ.status.join(','), itemName: summ.itemName, itemCreated: summ.createdDate, itemLastUpdated: summ.lastUpdatedDate,
      };
      // fix #10: an existing listing is updated (text fields; the image is not downloaded again), a FnSKU repeated in the payload is stored once
      const existing = listings.find((i) => i.fnSKU === summ.fnSku) ?? insertItems.find((i) => i.fnSKU === summ.fnSku);
      if (existing) {
        Object.assign(existing, fields);
        if (listings.includes(existing) && !updateItems.includes(existing)) updateItems.push(existing);
        continue;
      }
      const guid = newGuid().replaceAll('-', '');
      // fix #50: forward-slash relative path, and the extension of the URL PATH (a query string used to end up in it); old values stay readable
      let fileName = guid;
      if (summ.mainImage != null) {
        fileName += imageExtension(summ.mainImage.link);
        if (!isNullOrWhiteSpace(summ.mainImage.link)) {
          const images = this.deps.images;
          if (!images) throw new Error('No ImageStore configured');
          const bytes = await images.download(summ.mainImage.link);
          await images.saveNew(fileName, bytes);
        }
      }
      insertItems.push(newListingItems({
        id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, shipmentId, fnSKU: summ.fnSku, ...fields,
        base64ImageUrl: 'imageupload/' + fileName, imageHeight: summ.mainImage?.height ?? 0, imageWidth: summ.mainImage?.width ?? 0,
      }));
    }
    await this.insertRange(insertItems, token.personId);
    await this.updateRange(updateItems, token.personId);
  }

  /**
   * One row per active item of the person's shipment, with its listing and latest active adjustment (fix #20: duplicate shipment rows and
   * several adjustments used to repeat items).
   */
  async getGridDetailViewModel(shipmentId: string, personId: string): Promise<AllShipmentDetailViewModel[]> {
    const pid = personId.toLowerCase();
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT s.Id AS ShipmentItemId,
             CASE WHEN l.Id IS NULL THEN '--Title not found--' ELSE l.ItemName END AS Title,
             CASE WHEN l.Id IS NULL THEN '' ELSE l.ASIN END AS ASIN,
             COALESCE(s.FulfillmentNetworkSKU, '') AS FnSKU,
             CASE WHEN l.Id IS NULL THEN '' ELSE COALESCE(l.Base64ImageUrl, '') END AS ImageDataUrl,
             CASE WHEN l.Id IS NULL THEN 0 ELSE l.ImageWidth END AS ImageWidth,
             CASE WHEN l.Id IS NULL THEN 0 ELSE l.ImageHeight END AS ImageHeight,
             s.QuantityReceived, s.QuantityShipped, s.QuantityShipped - s.QuantityReceived AS Discrepancy,
             s0.AdjustedShipped, s0.AdjustedReceived, s0.AdjustedShipped - s0.AdjustedReceived AS AdjustedDiscrepancy
      FROM (SELECT DISTINCT ShipmentId, PersonId FROM AllShipments WHERE IsActive = 1) a
      INNER JOIN ShipmentItems s ON a.ShipmentId = s.ShipmentId AND s.PersonId = a.PersonId
      LEFT JOIN ListingItems l ON (s.FulfillmentNetworkSKU = l.FnSKU OR (s.FulfillmentNetworkSKU IS NULL AND l.FnSKU IS NULL))
                              AND (s.ShipmentId = l.ShipmentId OR (s.ShipmentId IS NULL AND l.ShipmentId IS NULL))
                              AND s.PersonId = l.PersonId AND s.IsActive = l.IsActive
      LEFT JOIN ShipmentAdjustments s0 ON s0.Id = (SELECT x.Id FROM ShipmentAdjustments x WHERE x.ShipmentItemId = s.Id AND x.IsActive = 1 ORDER BY x.ModifiedOn DESC, x.Id DESC LIMIT 1)
      WHERE a.PersonId = ${pid} AND s.PersonId = ${pid} AND s.IsActive = 1 AND a.ShipmentId = ${shipmentId} AND s.ShipmentId = ${shipmentId}
      ORDER BY s.Id, l.Id`);
    const nn = (v: unknown) => (v === null || v === undefined ? null : dbNum(v));
    return rows.map((r) => newAllShipmentDetailViewModel({
      shipmentItemId: String(r.ShipmentItemId), title: r.Title as string, asin: r.ASIN as string, fnSKU: String(r.FnSKU), imageDataUrl: String(r.ImageDataUrl),
      imageWidth: dbNum(r.ImageWidth), imageHeight: dbNum(r.ImageHeight), quantityReceived: dbNum(r.QuantityReceived), quantityShipped: dbNum(r.QuantityShipped),
      discrepancy: dbNum(r.Discrepancy), adjustedShipped: nn(r.AdjustedShipped), adjustedReceived: nn(r.AdjustedReceived), adjustedDiscrepancy: nn(r.AdjustedDiscrepancy),
    }));
  }
}

/** ".jpg" from "https://x/y/pic.jpg?v=1": the extension of the URL path only, lower-cased; "" when there is none or the link is not a URL. */
export function imageExtension(link: string | null | undefined): string {
  if (!link) return '';
  let path: string;
  try { path = new URL(link).pathname; } catch { path = link.split(/[?#]/)[0]!; }
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(path);
  return m ? `.${m[1]!.toLowerCase()}` : '';
}
