import { sql, type SQL } from 'drizzle-orm';
import { formatMMMCommaYyyy, toMySqlDateTime } from '../../common/dates.js';
import { roundHalfEven, truncToInt } from '../../common/dotnetMath.js';
import { ZERO_GUID } from '../../db/csharpDefaults.js';
import { tableMeta } from '../../db/schema/meta.js';
import type { Repositories } from '../../repositories/index.js';
import { dbNum, rawRows, type RepoDeps } from '../../repositories/support.js';
import { newAdminDashboardDataViewModel, type AdminDashboardDataViewModel, type AdminDashboardRequestViewModel } from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, scopeRawSql, type AdminScope } from '../scope.js';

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
const tbl = (name: string): SQL => sql.raw(`\`${name}\``); // table names are the trusted constants above
/** string.IsNullOrWhiteSpace(x) == false as EF translates it; RTRIM makes MySQL ignore trailing spaces like SQL Server. */
const notBlank = (col: string): SQL => sql.raw(`(${col} IS NOT NULL AND RTRIM(${col}) <> '')`);

/**
 * DashboardDatabase of the admin tool: the same seven Backend* tables and figures as the customer dashboard, but for any client (or all of them):
 *   - PersonId + PersonTokenId both given: that merchant;  - only PersonId: that client;  - otherwise: everybody.
 * Fixes ADMIN_QUIRKS 24: a PersonTokenId without a PersonId now means that merchant (the .NET fell through to "everybody"), and every
 * figure is limited to the merchants the signed-in user may see (ADMIN_QUIRKS 19): "all" is the sum of the granted ones, an other client / merchant gives zeros.
 */
export class AdminDashboardRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}

  /** `(from s ... select s.ExpectedAmount).Sum() ?? 0.0` */
  private async sumNullable(table: string, col: string, scope: SQL): Promise<number> {
    const r = await rawRows<{ v: unknown }>(this.deps.db, sql`SELECT SUM(${sql.raw(col)}) AS v FROM ${tbl(table)} WHERE ${scope}`);
    const v = r[0]?.v;
    return v === null || v === undefined ? 0.0 : dbNum(v);
  }
  /** `select s.ReimbursedAmount ?? 0.0).Sum()` */
  private async sumReimbursed(table: string, scope: SQL): Promise<number> {
    const r = await rawRows<{ v: unknown }>(this.deps.db, sql`SELECT COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v FROM ${tbl(table)} WHERE ${scope}`);
    return dbNum(r[0]!.v);
  }
  /** `select 1).Sum()` */
  private async countRows(table: string, scope: SQL): Promise<number> {
    const r = await rawRows<{ v: unknown }>(this.deps.db, sql`SELECT COUNT(*) AS v FROM ${tbl(table)} WHERE ${scope}`);
    return dbNum(r[0]!.v);
  }
  /** Sum over the seven tables in C# order. */
  private async sumAll(scope: SQL): Promise<number> {
    let total = 0;
    let first = true;
    for (const k of ORDER) {
      const v = await this.sumReimbursed(T[k], scope);
      total = first ? v : total + v;
      first = false;
    }
    return total;
  }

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
    const base: SQL = sql`${baseRequested} AND ${scopeRawSql(scope, 'PersonTokenId')}`;
    const start = toMySqlDateTime(viewModel.startDate);
    const end = toMySqlDateTime(viewModel.endDate);
    const created = sql`ExpectedAmount >= 0 AND CreatedOn >= ${start} AND CreatedOn <= ${end}`;
    const saved = sql`CaseLastSavedOn IS NOT NULL AND CaseLastSavedOn >= ${start} AND CaseLastSavedOn <= ${end}`;

    const er = result.expectedRefund;
    const rounded = async (k: TableKey) => truncToInt(roundHalfEven(await this.sumNullable(T[k], 'ExpectedAmount', sql`${base} AND ${created}`)));
    er.shipments = await rounded('shipments');
    er.lost = await rounded('lost');
    er.disposed = await rounded('disposed');
    er.missing = await rounded('missing');
    er.damaged = await rounded('damaged');
    er.underpaid = await rounded('underpaid');
    er.fee = await rounded('fee');
    er.total = er.shipments + er.lost + er.damaged + er.disposed + er.missing + er.underpaid + er.fee;

    // the original compares `CaseStatus == "Open"`, which SQL Server evaluates ignoring case and trailing spaces
    const open = sql`${base} AND RTRIM(CaseStatus) = 'Open' AND ${saved}`;
    result.openCases = 0;
    for (const k of ORDER) result.openCases += await this.countRows(T[k], open);

    result.totalReimbursements = truncToInt(roundHalfEven(await this.sumAll(sql`${base} AND ${saved}`)));

    const withCase = sql`${base} AND ${notBlank('CaseId')} AND ${saved}`;
    result.totalCases = 0;
    for (const k of ORDER) result.totalCases += await this.countRows(T[k], withCase);

    const graph = new Map<string, { y: number; m: number; value: number }>();
    const sy = viewModel.startDate.getUTCFullYear(), ey = viewModel.endDate.getUTCFullYear();
    for (let y = sy; y <= ey; y++) {
      const mStart = y === sy ? viewModel.startDate.getUTCMonth() + 1 : 1;
      const mEnd = y === ey ? viewModel.endDate.getUTCMonth() + 1 : 12;
      for (let m = mStart; m <= mEnd; m++) {
        const key = `${y}-${m}`;
        if (graph.has(key)) continue;
        const value = await this.sumAll(sql`${base} AND ${saved} AND MONTH(CaseLastSavedOn) = ${m} AND YEAR(CaseLastSavedOn) = ${y}`);
        graph.set(key, { y, m, value });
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
