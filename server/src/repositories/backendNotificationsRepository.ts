import { CommonRepository } from '../db/commonRepository.js';
import { backendNotifications } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import type { BackendNotifications } from '../db/schema/entities.js';
import type { RepoDeps } from './support.js';

/** BackendNotificationsDatabase */
export class BackendNotificationsRepository extends CommonRepository<BackendNotifications> {
  constructor(deps: RepoDeps) {
    super(deps.db, backendNotifications, tableMeta.backendNotifications, { now: deps.now });
  }
  async insertNotification(notification: BackendNotifications): Promise<void> {
    await this.insert(notification, notification.personId);
  }
}
