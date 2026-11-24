import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { shipmentAdjustments } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newShipmentAdjustments, type ShipmentAdjustments } from '../db/schema/entities.js';
import { newShipmentAdjustViewModel, type ShipmentAdjustRequestViewModel, type ShipmentAdjustViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';
import type { Repositories } from './index.js';

/** ShipmentAdjustmentsDatabase */
export class ShipmentAdjustmentsRepository extends CommonRepository<ShipmentAdjustments> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, shipmentAdjustments, tableMeta.shipmentAdjustments, { now: deps.now });
  }

  /** Upsert by (ShipmentItemId, ShipmentId, SKU, FnSKU, PersonId) — note: NOT by Region — then a BackendNotification. */
  async storeAdjustments(viewModel: ShipmentAdjustRequestViewModel): Promise<void> {
    const item = await this.repos.shipmentItems.getShipmentItemById(viewModel.shipmentItemId);
    if (!item) return;
    const existing = (await this.get(
      (s) => guidEq(s.shipmentItemId, viewModel.shipmentItemId) && s.isActive === true && s.shipmentId === item.shipmentId && s.sku === item.sellerSKU
        && s.fnSKU === item.fulfillmentNetworkSKU && guidEq(s.personId, item.personId),
      and(eq(shipmentAdjustments.shipmentItemId, viewModel.shipmentItemId.toLowerCase()), eq(shipmentAdjustments.isActive, true)),
    ))[0];
    if (!existing) {
      await this.insert(newShipmentAdjustments({
        id: newGuid(), personId: item.personId, shipmentItemId: viewModel.shipmentItemId, personTokenId: item.personTokenId,
        region: item.region ?? '', sku: item.sellerSKU ?? '', shipmentId: item.shipmentId ?? '', fnSKU: item.fulfillmentNetworkSKU ?? '',
        adjustedShipped: viewModel.shippedQuantity, adjustedReceived: viewModel.receivedQuantity,
      }), viewModel.personId);
    } else {
      existing.adjustedShipped = viewModel.shippedQuantity;
      existing.adjustedReceived = viewModel.receivedQuantity;
      await this.update(existing, viewModel.personId);
    }
    await this.repos.backendNotifications.insertNotification(newBackendNotifications({
      personId: item.personId, region: item.region ?? '', personTokenId: item.personTokenId, notificationId: item.shipmentId,
      notificationMessage: 'Shipped Quantity adjusted for this Shipment Id for this SellerSKU: ' + (item.sellerSKU ?? ''),
      notificationDate: this.nowFn(), highlightColor: 1, isDismissed: false,
    }));
  }

  /** Here the lookup DOES include Region (unlike storeAdjustments). */
  async getAdjustment(shipmentItemId: string): Promise<ShipmentAdjustViewModel | null> {
    const item = await this.repos.shipmentItems.getShipmentItemById(shipmentItemId);
    if (!item) return null;
    const existing = (await this.get(
      (s) => guidEq(s.shipmentItemId, shipmentItemId) && s.isActive === true && s.shipmentId === item.shipmentId && s.sku === item.sellerSKU
        && s.fnSKU === item.fulfillmentNetworkSKU && guidEq(s.personId, item.personId) && s.region === item.region,
      and(eq(shipmentAdjustments.shipmentItemId, shipmentItemId.toLowerCase()), eq(shipmentAdjustments.isActive, true)),
    ))[0];
    if (!existing) return null;
    return newShipmentAdjustViewModel({
      shipmentItemId, shipmentId: existing.shipmentId, personId: existing.personId, id: existing.id, region: existing.region, sku: existing.sku,
      fnSKU: existing.fnSKU, adjustedShipped: existing.adjustedShipped as number, adjustedReceived: existing.adjustedReceived as number,
    });
  }
}
