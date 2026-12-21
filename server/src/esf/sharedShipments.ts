/**
 * Central fetch, Phase 3 step 3 (inbound shipments): Refunzo owns the inbound shipment items.
 *
 * SellerQI still asks Amazon for the short list of closed shipments in its window (one or two calls), but no longer asks for
 * every shipment's items (one call per shipment): it reads the items Refunzo already saved (POST /internal/v1/data/shipment-items,
 * scope data:read). Shipments Refunzo does not have are fetched by SellerQI itself. Read only.
 */
import { z } from 'zod';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';

export const MAX_SHIPMENTS = 500;

const bodySchema = z.object({
  sfUserId: z.string().trim().min(1).max(64),
  shipmentIds: z.array(z.string().trim().min(1).max(100)).min(1).max(MAX_SHIPMENTS),
});

export interface SharedShipmentItem { SellerSKU: string | null; FulfillmentNetworkSKU: string | null; QuantityShipped: number; QuantityReceived: number }
export interface SharedShipment { shipmentId: string; items: SharedShipmentItem[] }

export async function shipmentItemsFor(repos: Pick<Repositories, 'persons' | 'shipmentItems'>, body: unknown): Promise<{ shipments: SharedShipment[] }> {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'Invalid request: sfUserId and shipmentIds (1 to 500) are required.');
  const person = await repos.persons.getBySfUserId(parsed.data.sfUserId);
  if (!person) throw new HttpError(404, 'No account for this person.');
  const rows = await repos.shipmentItems.itemsForShipments(person.id, parsed.data.shipmentIds);
  const byShipment = new Map<string, SharedShipmentItem[]>();
  for (const r of rows) {
    const id = r.shipmentId ?? '';
    if (!id) continue;
    const list = byShipment.get(id) ?? [];
    list.push({ SellerSKU: r.sellerSKU ?? null, FulfillmentNetworkSKU: r.fulfillmentNetworkSKU ?? null, QuantityShipped: r.quantityShipped, QuantityReceived: r.quantityReceived });
    byShipment.set(id, list);
  }
  return { shipments: [...byShipment].map(([shipmentId, items]) => ({ shipmentId, items })) };
}
