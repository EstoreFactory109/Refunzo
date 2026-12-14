import { and, eq } from 'drizzle-orm';
import { newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { shipmentUploads } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newShipmentUploads, type ShipmentUploads } from '../db/schema/entities.js';
import { newShipmentUploadViewViewModel, type ShipmentUploadViewModel, type ShipmentUploadViewViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';
import type { Repositories } from './index.js';

/** ShipmentUploadsDatabase */
export class ShipmentUploadsRepository extends CommonRepository<ShipmentUploads> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, shipmentUploads, tableMeta.shipmentUploads, { now: deps.now });
  }

  /** Looks the shipment up by id only (the controller checks ownership first), stores the file, then notifies the back office. */
  async uploadShipmentFile(viewModel: ShipmentUploadViewModel): Promise<void> {
    const shipment = await this.repos.allShipments.getAllShipmentById(viewModel.allShipmentId);
    if (!shipment) return;
    const upload = newShipmentUploads({
      id: newGuid(), allShipmentId: shipment.id, personId: shipment.personId, region: shipment.region, personTokenId: shipment.personTokenId,
      shipmentId: shipment.shipmentId, documentType: viewModel.documentType, originalFileName: viewModel.originalFileName, documentData: viewModel.documentData,
    });
    await this.insert(upload, viewModel.personId);
    await this.repos.backendNotifications.insertNotification(newBackendNotifications({
      personId: upload.personId, region: upload.region ?? '', personTokenId: upload.personTokenId, notificationId: upload.shipmentId,
      notificationMessage: 'Invoicing / Lading documents uploaded for this shipment id.', notificationDate: this.nowFn(), isDismissed: false, highlightColor: 1,
    }));
  }

  async getUploadedFiles(allShipmentId: string): Promise<ShipmentUploadViewViewModel[]> {
    // only the three columns the list shows (the old `get` loaded every document's bytes just to list the names); same WHERE, same rows
    const rows = await this.db.select({ id: shipmentUploads.id, originalFileName: shipmentUploads.originalFileName, documentType: shipmentUploads.documentType })
      .from(shipmentUploads).where(and(eq(shipmentUploads.allShipmentId, allShipmentId.toLowerCase()), eq(shipmentUploads.isActive, true)));
    return rows.map((s) => newShipmentUploadViewViewModel({ shipmentUploadId: s.id, originalFileName: s.originalFileName, documentType: s.documentType }));
  }

  /** fileName '' and an empty array when the upload does not exist or is inactive. */
  async getActualFile(shipmentUploadId: string): Promise<{ fileName: string; data: Buffer }> {
    const upload = await this.getById(shipmentUploadId);
    return upload ? { fileName: upload.originalFileName, data: upload.documentData } : { fileName: '', data: Buffer.alloc(0) };
  }
}
