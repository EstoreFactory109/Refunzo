import { and, eq } from 'drizzle-orm';
import { guidEq } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { backendPersons, notifications } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import type { Notifications } from '../db/schema/entities.js';
import { newNotificationGridViewModel, type NotificationGridViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';

/** NotificationsDatabase */
export class NotificationsRepository extends CommonRepository<Notifications> {
  constructor(private readonly deps: RepoDeps) {
    super(deps.db, notifications, tableMeta.notifications, { now: deps.now });
  }

  async insertNotification(notification: Notifications): Promise<void> {
    await this.insert(notification, notification.backendPersonId ?? ZERO_GUID);
  }

  /**
   * INNER JOIN BackendPersons (no IsActive filter on it), WHERE PersonId = @p AND IsDismissed = 0 AND IsActive = 1 — no ORDER BY.
   * Row order is the table order (PK, which is creation order for ids made by newGuid()).
   */
  async getNotificationGridData(personId: string): Promise<NotificationGridViewModel[]> {
    const rows = await this.deps.db
      .select({ n: notifications, b: { name: backendPersons.name } })
      .from(notifications)
      .innerJoin(backendPersons, eq(notifications.backendPersonId, backendPersons.id))
      .where(and(eq(notifications.personId, personId.toLowerCase()), eq(notifications.isDismissed, false), eq(notifications.isActive, true)))
      .orderBy(notifications.id);
    return rows.map(({ n, b }) =>
      newNotificationGridViewModel({
        id: n.id, personId: n.personId, backendPersonId: n.backendPersonId ?? ZERO_GUID, personTokenId: n.personTokenId, region: n.region,
        backendPersonName: b.name, notificationId: n.notificationId ?? '',
        notificattionMessage: n.notificationMessage ?? '', // sic: the typo is the real JSON property name
        notificationDate: n.notificationDate, isDismissed: n.isDismissed, highlightColor: n.highlightColor,
      }),
    );
  }

  /** GetById (IsActive only) -> IsDismissed = true -> Update(.., personId). */
  async updateDismissStatus(notificationId: string, personId: string): Promise<void> {
    const notification = await this.getById(notificationId);
    if (notification) {
      notification.isDismissed = true;
      await this.update(notification, personId);
    }
  }

  async saveHighlightColor(notificationId: string, color: number, personId: string): Promise<void> {
    const existing = (await this.get((s) => s.isActive && guidEq(s.id, notificationId), eq(notifications.id, notificationId.toLowerCase())))[0];
    if (existing) {
      existing.highlightColor = color;
      await this.update(existing, personId);
    }
  }
}
