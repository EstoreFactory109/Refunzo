import { and, eq, inArray } from 'drizzle-orm';
import { newGuid } from '../common/guid.js';
import { guidEq } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { shipmentItems } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newShipmentItems, type PersonTokens, type ShipmentItems } from '../db/schema/entities.js';
import { newShipmentItemViewModel, type ShipmentItemViewModel, type ShipmentItemsResponseViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';

/** ShipmentItemsDatabase */
export class ShipmentItemsRepository extends CommonRepository<ShipmentItems> {
  constructor(deps: RepoDeps) {
    super(deps.db, shipmentItems, tableMeta.shipmentItems, { now: deps.now });
  }

  /** A person's active items of these shipments (central fetch: eStore Factory reads them instead of asking Amazon). Read only. */
  async itemsForShipments(personId: string, shipmentIds: readonly string[]): Promise<ShipmentItems[]> {
    if (!shipmentIds.length) return [];
    const wanted = new Set(shipmentIds);
    return this.get(
      (s) => guidEq(s.personId, personId) && s.isActive === true && wanted.has(s.shipmentId ?? ''),
      and(eq(shipmentItems.personId, personId.toLowerCase()), eq(shipmentItems.isActive, true), inArray(shipmentItems.shipmentId, [...wanted])),
    );
  }

  async getShipmentItemById(shipmentItemId: string): Promise<ShipmentItemViewModel | null> {
    const s = (await this.get((x) => guidEq(x.id, shipmentItemId) && x.isActive === true, eq(shipmentItems.id, shipmentItemId.toLowerCase())))[0];
    if (!s) return null;
    return newShipmentItemViewModel({
      id: s.id, personId: s.personId, region: s.region, personTokenId: s.personTokenId, shipmentId: s.shipmentId,
      sellerSKU: s.sellerSKU, fulfillmentNetworkSKU: s.fulfillmentNetworkSKU,
      quantityShipped: s.quantityShipped, quantityReceived: s.quantityReceived, quantityInCase: s.quantityInCase,
    });
  }

  /**
   * Upsert by (ShipmentId, FulfillmentNetworkSKU) for the token's person and region (fix #10: the original only inserted, so quantities
   * received after the first import were never updated, and a key repeated in one payload was inserted twice; now the last occurrence wins).
   */
  async upsertShipmentItems(viewModel: ShipmentItemsResponseViewModel | null, token: PersonTokens): Promise<void> {
    const insertEntities: ShipmentItems[] = [];
    const updateEntities: ShipmentItems[] = [];
    const itemData = viewModel?.payload?.itemData;
    if (!itemData) return;
    const shipments = itemData.map((s) => s.shipmentId);
    const fnSkus = itemData.map((s) => s.fulfillmentNetworkSKU);
    const entities = await this.get(
      (s) => shipments.includes(s.shipmentId) && guidEq(s.personId, token.personId) && s.region === token.region && fnSkus.includes(s.fulfillmentNetworkSKU) && s.isActive === true,
      and(eq(shipmentItems.personId, token.personId.toLowerCase()), eq(shipmentItems.isActive, true)),
    );
    for (const model of itemData) {
      const entity = entities.find((s) => s.shipmentId === model.shipmentId && s.fulfillmentNetworkSKU === model.fulfillmentNetworkSKU);
      if (entity) {
        entity.sellerSKU = model.sellerSKU;
        entity.quantityShipped = model.quantityShipped;
        entity.quantityReceived = model.quantityReceived;
        entity.quantityInCase = model.quantityInCase;
        if (!updateEntities.includes(entity)) updateEntities.push(entity);
        continue;
      }
      const pending = insertEntities.find((s) => s.shipmentId === model.shipmentId && s.fulfillmentNetworkSKU === model.fulfillmentNetworkSKU);
      if (pending) {
        Object.assign(pending, { sellerSKU: model.sellerSKU, quantityShipped: model.quantityShipped, quantityReceived: model.quantityReceived, quantityInCase: model.quantityInCase });
        continue;
      }
      {
        insertEntities.push(newShipmentItems({
          id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, shipmentId: model.shipmentId,
          sellerSKU: model.sellerSKU, fulfillmentNetworkSKU: model.fulfillmentNetworkSKU,
          quantityShipped: model.quantityShipped, quantityReceived: model.quantityReceived, quantityInCase: model.quantityInCase,
        }));
      }
    }
    await this.insertRange(insertEntities, token.personId);
    await this.updateRange(updateEntities, token.personId);
  }
}
