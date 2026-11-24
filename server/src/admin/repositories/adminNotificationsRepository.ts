import { and, desc, eq } from 'drizzle-orm';
import { guidEq } from '../../common/guid.js';
import { backendNotifications, personTokens, persons } from '../../db/schema/tables.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import { newAdminNotificationGridViewModel, type AdminNotificationGridViewModel } from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, inScope, type AdminScope } from '../scope.js';
import { merchantLabel } from '../merchantLabel.js';

/** BackendNotificationsDatabase of the admin tool: the notifications the CUSTOMER side raised for the back office (new ticket, new case ...). */
export class AdminNotificationsRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}

  /**
   * Open notifications of the clients the user may see (fix ADMIN_QUIRKS 19), newest first. INNER JOIN Persons (no IsActive filter), LEFT JOIN PersonTokens for the merchant.
   */
  async getNotificationGridData(scope: AdminScope = SCOPE_ALL): Promise<AdminNotificationGridViewModel[]> {
    const rows = await this.deps.db.select({ n: backendNotifications, client: persons.name, sellerName: personTokens.sellerName, partner: personTokens.sellerPartnerId, tokenId: personTokens.id })
      .from(backendNotifications)
      .innerJoin(persons, eq(backendNotifications.personId, persons.id))
      .leftJoin(personTokens, eq(backendNotifications.personTokenId, personTokens.id))
      .where(and(eq(backendNotifications.isDismissed, false), eq(backendNotifications.isActive, true)))
      .orderBy(desc(backendNotifications.notificationDate), desc(backendNotifications.id));
    return rows.filter(({ n }) => inScope(scope, n.personId, n.personTokenId)).map(({ n, client, sellerName, partner, tokenId }) => newAdminNotificationGridViewModel({
      id: n.id, personId: n.personId, personTokenId: n.personTokenId, region: n.region, clientName: client,
      merchantName: tokenId === null ? '' : merchantLabel(sellerName, partner ?? ''),
      notificationId: n.notificationId ?? '', notificattionMessage: n.notificationMessage ?? '', // sic: the typo is the real JSON property name
      notificationDate: n.notificationDate, isDismissed: n.isDismissed, highlightColor: n.highlightColor,
    }));
  }

  /** GetById (active only) -> IsDismissed = true. Unknown id: nothing happens. */
  async updateDismissStatus(notificationId: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const n = await this.repos.backendNotifications.getById(notificationId);
    if (n && inScope(scope, n.personId, n.personTokenId)) {
      n.isDismissed = true;
      await this.repos.backendNotifications.update(n, adminId);
    }
  }

  async saveHighlightColor(notificationId: string, color: number, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const n = (await this.repos.backendNotifications.get((s) => s.isActive && guidEq(s.id, notificationId), eq(backendNotifications.id, notificationId.toLowerCase())))[0];
    if (n && inScope(scope, n.personId, n.personTokenId)) {
      n.highlightColor = color;
      await this.repos.backendNotifications.update(n, adminId);
    }
  }
}
