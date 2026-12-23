import { sql, type SQL } from 'drizzle-orm';
import { formatMMMCommaYyyy, toMySqlDateTime } from '../../common/dates.js';
import { roundHalfEven, truncToInt } from '../../common/dotnetMath.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import { tableMeta } from '../../db/schema/meta.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import { allTableFigures } from '../../repositories/dashboardFigures.js';
import { claimInWindow } from '../../repositories/claimDates.js';
import { newAdminDashboardDataViewModel, type AdminDashboardDataViewModel, type AdminDashboardRequestViewModel } from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { notDataOnlyRawSql, SCOPE_ALL, scopeRawSql, type AdminScope } from '../scope.js';

const T = {
  shipments: tableMeta.backendShipments.table,
  lost: tableMeta.backendLostInventory.table,
  disposed: tableMeta.backendDisposedInventory.table,
  missing: tableMeta.backendMissingInventory.table,
  damaged: tableMeta.backendDamagedInventory.table,
  underpaid: tableMeta.backendUnderpaid.table,
  fee: tableMeta.backendFees.table,
} as const;
type TableKey = keyof typeof T;
/** The order every C# sum of DashboardDatabase adds the seven tables in (floating point addition is not associative: the order is part of the result). */
const ORDER: TableKey[] = ['shipments', 'lost', 'disposed', 'missing', 'damaged', 'underpaid', 'fee'];

/**
 * DashboardDatabase of the admin tool: the same seven Backend* tables and figures as the customer dashboard, but for any client (or all of them):
 *   - PersonId + PersonTokenId both given: that merchant;  - only PersonId: that client;  - otherwise: everybody.
 * Fixes ADMIN_QUIRKS 24: a PersonTokenId without a PersonId now means that merchant (the .NET fell through to "everybody"), and every
 * figure is limited to the merchants the signed-in user may see (ADMIN_QUIRKS 19): "all" is the sum of the granted ones, an other client / merchant gives zeros.
 */
export class AdminDashboardRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}

  /**
   * Windows: ExpectedRefund uses CreatedOn, every other figure CaseLastSavedOn (rows without a case save time never count). Money is cast with
   * (int)Math.Round (banker's rounding). One chart point per calendar month between StartDate and EndDate, built from the case saves in that month.
   * ADMIN-QUIRK: the .NET month points counted a whole month even when the range started / ended inside it; like the customer dashboard (fix #19) they now count only
   * saves between StartDate and EndDate. AverageSuccessRatio is never set by the .NET admin dashboard and its page does not show it: stays 0.
   */
  async getDashboardViewModel(viewModel: AdminDashboardRequestViewModel, scope: AdminScope = SCOPE_ALL): Promise<AdminDashboardDataViewModel> {
    const result = newAdminDashboardDataViewModel();
    const hasToken = viewModel.personTokenId !== null && viewModel.personTokenId !== ZERO_GUID;
    const hasPerson = viewModel.personId !== null && viewModel.personId !== ZERO_GUID;
    // a merchant without a client: that merchant's rows (the merchant id already says whose they are)
    const baseRequested: SQL = !hasPerson && hasToken
      ? sql`IsActive = 1 AND PersonTokenId = ${viewModel.personTokenId!.toLowerCase()}`
      : hasPerson && hasToken
      ? sql`PersonId = ${viewModel.personId!.toLowerCase()} AND IsActive = 1 AND PersonTokenId = ${viewModel.personTokenId!.toLowerCase()}`
      : hasPerson ? sql`PersonId = ${viewModel.personId!.toLowerCase()} AND IsActive = 1` : sql`IsActive = 1`;
    const base: SQL = sql`${baseRequested} AND ${scopeRawSql(scope, 'PersonTokenId')} AND ${notDataOnlyRawSql}`;
    const start = toMySqlDateTime(viewModel.startDate);
    const end = toMySqlDateTime(viewModel.endDate);
    // expected refund: claims that happened inside the window plus open balances (claimDates.ts), as the customer dashboard
    const created = (k: TableKey) => sql`ExpectedAmount >= 0 AND ${claimInWindow(k, start, end)}`;
    const saved = sql`CaseLastSavedOn IS NOT NULL AND CaseLastSavedOn >= ${start} AND CaseLastSavedOn <= ${end}`;

    const f = await allTableFigures(this.deps.db, T, base, created, saved); // every table at once (was 28 + 7 x months queries in a row)
    /** Sum over the seven tables in C# order. */
    const sumAll = (pick: (k: TableKey) => number): number => {
      let total = 0;
      let first = true;
      for (const k of ORDER) {
        const v = pick(k);
        total = first ? v : total + v;
        first = false;
      }
      return total;
    };

    const er = result.expectedRefund;
    const rounded = (k: TableKey) => truncToInt(roundHalfEven(f[k].expected ?? 0.0));
    er.shipments = rounded('shipments');
    er.lost = rounded('lost');
    er.disposed = rounded('disposed');
    er.missing = rounded('missing');
    er.damaged = rounded('damaged');
    er.underpaid = rounded('underpaid');
    er.fee = rounded('fee');
    er.total = er.shipments + er.lost + er.damaged + er.disposed + er.missing + er.underpaid + er.fee;

    // the original compares `CaseStatus == "Open"`, which SQL Server evaluates ignoring case and trailing spaces (tableFigures: RTRIM)
    result.openCases = 0;
    for (const k of ORDER) result.openCases += f[k].open;

    // every reimbursement and every case, whatever the window (QUIRKS 19 / ADMIN_QUIRKS 25, 2026-12-23)
    result.totalReimbursements = truncToInt(roundHalfEven(sumAll((k) => f[k].reimbursedAllTime)));

    result.totalCases = 0;
    for (const k of ORDER) result.totalCases += f[k].withCase;

    const graph = new Map<string, { y: number; m: number; value: number }>();
    const sy = viewModel.startDate.getUTCFullYear(), ey = viewModel.endDate.getUTCFullYear();
    for (let y = sy; y <= ey; y++) {
      const mStart = y === sy ? viewModel.startDate.getUTCMonth() + 1 : 1;
      const mEnd = y === ey ? viewModel.endDate.getUTCMonth() + 1 : 12;
      for (let m = mStart; m <= mEnd; m++) {
        const key = `${y}-${m}`;
        if (graph.has(key)) continue;
        graph.set(key, { y, m, value: sumAll((k) => f[k].months.get(key) ?? 0) });
      }
    }
    result.chartLables = [];
    result.chartDataPoints = [];
    for (const g of graph.values()) {
      result.chartLables.push(formatMMMCommaYyyy(new Date(Date.UTC(g.y, g.m - 1, 1))));
      result.chartDataPoints.push(g.value);
    }
    return result;
  }
}
