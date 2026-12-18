import { describe, expect, it } from 'vitest';
import { shipmentItemsFor } from '../../src/esf/sharedShipments.js';
import type { Repositories } from '../../src/repositories/index.js';

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const item = (shipmentId: string, fn: string, shipped: number, received: number) => ({
  shipmentId, sellerSKU: `sku-${fn}`, fulfillmentNetworkSKU: fn, quantityShipped: shipped, quantityReceived: received,
});

function repos(items: ReturnType<typeof item>[], person: { id: string } | null = { id: 'p1' }) {
  const asked: { personId: string; ids: readonly string[] }[] = [];
  const r = {
    persons: { getBySfUserId: async () => person },
    shipmentItems: { itemsForShipments: async (personId: string, ids: readonly string[]) => { asked.push({ personId, ids }); return items.filter((i) => ids.includes(i.shipmentId)); } },
  } as unknown as Pick<Repositories, 'persons' | 'shipmentItems'>;
  return { r, asked };
}

describe('shipmentItemsFor', () => {
  it('answers the items of the shipments Refunzo has, grouped by shipment', async () => {
    const { r, asked } = repos([item('FBA1', 'X1', 10, 9), item('FBA1', 'X2', 5, 5), item('FBA2', 'X3', 1, 1)]);
    const out = await shipmentItemsFor(r, { sfUserId: SF, shipmentIds: ['FBA1', 'FBA9'] });
    expect(asked).toEqual([{ personId: 'p1', ids: ['FBA1', 'FBA9'] }]);
    expect(out.shipments).toEqual([{ shipmentId: 'FBA1', items: [
      { SellerSKU: 'sku-X1', FulfillmentNetworkSKU: 'X1', QuantityShipped: 10, QuantityReceived: 9 },
      { SellerSKU: 'sku-X2', FulfillmentNetworkSKU: 'X2', QuantityShipped: 5, QuantityReceived: 5 },
    ] }]);
  });

  it('refuses a bad request and an unknown person', async () => {
    await expect(shipmentItemsFor(repos([]).r, { sfUserId: SF, shipmentIds: [] })).rejects.toMatchObject({ status: 400 });
    await expect(shipmentItemsFor(repos([], null).r, { sfUserId: SF, shipmentIds: ['FBA1'] })).rejects.toMatchObject({ status: 404 });
  });
});
