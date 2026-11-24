import { useEffect, useRef, useState } from 'react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { TopProgress } from '../../ui/TopProgress';
import { PageHeader } from '../../ui/PageHeader';
import { useEarningsChart } from '../../lib/useEarningsChart';
import { ChartSkeleton } from '../../ui/skeletons';
import { StatCard } from '../../ui/StatCard';
import { errorText, responseError } from '../../lib/errors';
import { send } from '../api';
import { ClientMerchantSelects, guidEq, useClientMerchant } from '../clientMerchant';
import { useAdminNav } from '../AdminLayout';
import { ZERO_GUID } from '../state/session';
import type { AdminDashboardDataViewModel } from '../types/wire';

const COUNTRY_CURRENCY: Record<string, string> = {
  USA: '$', ITA: '€', BEL: '€', FRA: '€', ESP: '€', GBR: '£', SGP: '$', SWE: 'kr', TUR: '₺', CAN: '$', DEU: '€', ZAF: 'R', BRA: 'R$',
  ARE: 'د.إ', EGY: '£', POL: 'zł', JPN: '¥', SAU: '﷼', NLD: 'ƒ', AUS: '$', IND: '₹', MEX: '$',
};

const emptyViewModel = (): AdminDashboardDataViewModel => ({
  expectedRefund: { shipments: 0, lost: 0, damaged: 0, disposed: 0, missing: 0, underpaid: 0, fee: 0, total: 0 },
  openCases: 0, averageSuccessRatio: 0, totalReimbursements: 0, totalCases: 0, chartDataPoints: [], chartLables: [],
});

const p2 = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** DateTime.Today.AddDays(1) */
const tomorrow = (): Date => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1); };
/** DateTime.AddMonths(-9): the day is clamped to the length of the target month */
const addMonths = (d: Date, n: number): Date => {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
};

/**
 * Dashboard.razor ("/dashboard", "Client Dashboard"): date range + client + merchant pick the figures of the four cards and the earnings chart.
 * Fixes: the figures are only replaced by a successful answer (a failure shows a message and keeps the old numbers); the data is requested once the pick lists
 * are known (the Blazor page requested it several times in a row from timers).
 */
export default function Dashboard() {
  useAdminNav('dashboard');
  const pick = useClientMerchant();
  const [viewModel, setViewModel] = useState<AdminDashboardDataViewModel>(emptyViewModel);
  const [startDate, setStartDate] = useState(() => ymd(addMonths(tomorrow(), -9)));
  const [endDate, setEndDate] = useState(() => ymd(tomorrow()));
  const [isLoading, setIsLoading] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const [error, setError] = useState('');
  const tipRef = useRef<HTMLSpanElement>(null);
  const [dataReady, setDataReady] = useState(false);

  useEffect(() => {
    if (!pick.loaded || startDate === '' || endDate === '') return;
    let cancelled = false;
    void (async () => {
      setIsLoading(true);
      setError('');
      try {
        const r = await send('POST', 'Dashboard/data', { personId: pick.clientId, personTokenId: pick.merchantId, startDate: `${startDate}T00:00:00`, endDate: `${endDate}T00:00:00` });
        if (cancelled) return;
        if (!r.ok) setError(responseError(r, 'Loading the dashboard'));
        else {
          // merged over zeros: an answer with a missing part shows zeros instead of crashing the page
          const d = r.json<Partial<AdminDashboardDataViewModel>>() ?? {};
          const z = emptyViewModel();
          setDataReady(true);
          setViewModel({
            ...z, ...d, expectedRefund: { ...z.expectedRefund, ...(d.expectedRefund ?? {}) },
            chartDataPoints: Array.isArray(d.chartDataPoints) ? d.chartDataPoints : [], chartLables: Array.isArray(d.chartLables) ? d.chartLables : [],
          });
        }
      } catch (e) {
        console.error(e);
        if (!cancelled) setError(errorText(e, 'Loading the dashboard'));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [pick.loaded, pick.clientId, pick.merchantId, startDate, endDate]);

  // The Blazorise LineChart (aspect ratio 5), cleared and refilled whenever the data was loaded; its code loads in the background.
  const { canvasRef, ready: chartReady } = useEarningsChart(true, viewModel.chartLables, viewModel.chartDataPoints);
  /** nothing is known yet: placeholders instead of zeros */
  const waiting = !dataReady && (isLoading || !pick.loaded);

  /** The currency symbol: of the chosen merchant; for "All Merchants" only when the client has exactly one. */
  const currency = (): string => {
    if (guidEq(pick.merchantId, ZERO_GUID)) return pick.merchants.length === 2 ? COUNTRY_CURRENCY[pick.merchants[1]!.region ?? ''] ?? '' : '';
    return COUNTRY_CURRENCY[pick.merchants.find((m) => guidEq(m.personTokenId, pick.merchantId))?.region ?? ''] ?? '';
  };
  const cur = currency();
  const er = viewModel.expectedRefund;
  const tip: [string, number][] = [['Shipments', er.shipments], ['Lost', er.lost], ['Damaged', er.damaged], ['Disposed', er.disposed], ['Missing', er.missing], ['Underpaid', er.underpaid], ['Fees', er.fee]];

  return (
    <>
      <PageHeader title="Client Dashboard" subtitle="Expected refunds and reimbursements for the selected client, merchant and period." />

      <div className="ui-card ui-toolbar">
        <div className="ui-field ui-field-sm">
          <label className="ui-label" htmlFor="dash-start">Start</label>
          <input id="dash-start" type="date" className="form-control" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div className="ui-field ui-field-sm">
          <label className="ui-label" htmlFor="dash-end">End</label>
          <input id="dash-end" type="date" className="form-control" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <ClientMerchantSelects pick={pick} />
      </div>

      <ErrorBanner message={error || pick.error} onClose={() => setError('')} />
      <TopProgress active={isLoading || !pick.loaded} />

      <div className="ui-stats">
        <StatCard loading={waiting} label="Expected Refund" value={er.total} prefix={cur} icon="fa-hand-holding-usd"
          extra={(
            <span className="ui-info" ref={tipRef}>
              <button type="button" className="ui-info-btn" aria-label="Expected refund breakdown" aria-expanded={tipOpen}
                onMouseEnter={() => setTipOpen(true)} onMouseLeave={() => setTipOpen(false)} onFocus={() => setTipOpen(true)} onBlur={() => setTipOpen(false)} onClick={() => setTipOpen(true)}>
                <i className="fa fa-info" aria-hidden="true" />
              </button>
              {tipOpen && (
                <div role="tooltip" className="ui-pop" style={{ right: 0, top: 'calc(100% + 8px)' }}>
                  <table><tbody>{tip.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v.toLocaleString('en-US')}</td></tr>)}</tbody></table>
                </div>
              )}
            </span>
          )} />
        <StatCard loading={waiting} label="Total Reimbursements" value={viewModel.totalReimbursements} prefix={cur} icon="fa-coins" />
        <StatCard loading={waiting} label="Open Cases" value={viewModel.openCases} icon="fa-folder-open" />
        <StatCard loading={waiting} label="Total Cases" value={viewModel.totalCases} icon="fa-briefcase" />
      </div>

      <div className="ui-card ui-card-pad">
        <h3 className="ui-card-title">Earnings Overview</h3>
        <div className="ui-chart"><canvas ref={canvasRef} aria-label="Reimbursements per month" role="img" />{(waiting || !chartReady) && <div className="ui-chart-over"><ChartSkeleton /></div>}</div>
      </div>
    </>
  );
}
