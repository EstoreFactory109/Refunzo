import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../../common/guid.js';
import { CommonRepository } from '../../db/commonRepository.js';
import { backendPersonsTokensAccess } from '../../db/schema/tables.js';
import { tableMeta } from '../../db/schema/meta.js';
import { newBackendPersonsTokensAccess, type BackendPersonsTokensAccess } from '../../db/schema/entities.js';
import type { RepoDeps } from '../../repositories/support.js';
import { newAdminBackendPersonsTokenAccessViewModel, type AdminBackendPersonsTokenAccessViewModel } from '../models/viewModels.js';

/** BackendPersonsTokenAccessDatabase: which client / merchant tokens an admin-tool user may see (only used to scope the pick lists, as in .NET). */
export class BackendPersonsTokenAccessRepository extends CommonRepository<BackendPersonsTokensAccess> {
  constructor(deps: RepoDeps) {
    super(deps.db, backendPersonsTokensAccess, tableMeta.backendPersonsTokensAccess, { now: deps.now, rewrapUpdateRangeErrors: false });
  }

  /** GetAllTokenAccesses: the active grants of one backend person. */
  async getAllTokenAccesses(backendPersonId: string): Promise<AdminBackendPersonsTokenAccessViewModel[]> {
    const rows = await this.get((t) => guidEq(t.backendPersonId, backendPersonId) && t.isActive === true,
      and(eq(backendPersonsTokensAccess.backendPersonId, backendPersonId.toLowerCase()), eq(backendPersonsTokensAccess.isActive, true)));
    return rows.map((t) => newAdminBackendPersonsTokenAccessViewModel({
      id: t.id, backendPersonId: t.backendPersonId, personTokenId: t.personTokenId, personId: t.personId, permissionGranted: t.permissionGranted,
    }));
  }

  /**
   * StoreAccessTokens: per entry update PermissionGranted of the (backend person, token) row, else insert it. A soft-deleted row is brought back to life with the new
   * value (fix ADMIN_QUIRKS 2: the .NET updated it but left it inactive, so the grant silently did nothing).
   */
  async storeAccessTokens(list: AdminBackendPersonsTokenAccessViewModel[], userId: string): Promise<void> {
    for (const item of list) {
      const existing = (await this.get((t) => guidEq(t.backendPersonId, item.backendPersonId) && guidEq(t.personTokenId, item.personTokenId),
        and(eq(backendPersonsTokensAccess.backendPersonId, item.backendPersonId.toLowerCase()), eq(backendPersonsTokensAccess.personTokenId, item.personTokenId.toLowerCase()))))[0];
      if (existing) {
        existing.permissionGranted = item.permissionGranted;
        existing.isActive = true;
        await this.update(existing, userId);
      } else {
        await this.insert(newBackendPersonsTokensAccess({
          id: newGuid(), backendPersonId: item.backendPersonId, personId: item.personId, personTokenId: item.personTokenId, permissionGranted: item.permissionGranted,
        }), userId);
      }
    }
  }
}
