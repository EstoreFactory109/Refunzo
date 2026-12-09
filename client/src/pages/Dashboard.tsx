import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { useActiveNav } from '../components/AuthLayout';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { useEarningsChart } from '../lib/useEarningsChart';
import { ChartSkeleton } from '../ui/skeletons';
import { firstFailure } from '../lib/parallel';
import { PageHeader } from '../ui/PageHeader';
import { StatCard } from '../ui/StatCard';
import { TokenSelect } from '../ui/TokenSelect';
import { errorText, responseError } from '../lib/errors';
import { useSession } from '../state/session';
import type { DashboardDataViewModel, PersonCreditCardGridViewModel, PersonTokenViewModel } from '../types/wire';

const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
const guidEq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const COUNTRY_CURRENCY: Record<string, string> = {
  USA: '$', ITA: '€', BEL: '€', FRA: '€', ESP: '€', GBR: '£', SGP: '$', SWE: 'kr', TUR: '₺', CAN: '$', DEU: '€', ZAF: 'R', BRA: 'R$',
  ARE: 'د.إ', EGY: '£', POL: 'zł', JPN: '¥', SAU: '﷼', NLD: 'ƒ', AUS: '$', IND: '₹', MEX: '$',
};

const emptyViewModel = (): DashboardDataViewModel => ({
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

export default function Dashboard() {
  useActiveNav('dashboard');
  const session = useSession();
  const gated = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;

  const [viewModel, setViewModel] = useState<DashboardDataViewModel>(emptyViewModel);
  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  const [currentToken, setCurrentTokenState] = useState(ZERO_GUID);
  const [startDate, setStartDate] = useState(() => ymd(addMonths(tomorrow(), -9)));
  const [endDate, setEndDate] = useState(() => ymd(tomorrow()));
  const [isLoading, setIsLoading] = useState(gated); // the first paint is already the placeholder
  const [dataReady, setDataReady] = useState(false);
  const [showhide, setShowhide] = useState<'none' | 'block'>('none');
  const [tipOpen, setTipOpen] = useState(false);
  const [error, setError] = useState('');

  const filterRef = useRef({ token: ZERO_GUID, start: startDate, end: endDate });
  const started = useRef(false);
  /** how many requests are running: the progress bar shows while any is */
  const pending = useRef(0);
  const begin = () => { pending.current += 1; setIsLoading(true); };
  const end = () => { pending.current = Math.max(0, pending.current - 1); if (pending.current === 0) setIsLoading(false); };

  /** POST Dashboard/data; the figures and the chart are only replaced by a successful answer. Returns the failure message, or '' when it worked. */
  const requestData = async (): Promise<string> => {
    const f = filterRef.current;
    const response = await api.send('POST', 'Dashboard/data', { merchantToken: f.token, startDate: `${f.start}T00:00:00`, endDate: `${f.end}T00:00:00` });
    if (!response.ok) return responseError(response, 'Loading the dashboard data');
    setViewModel({ ...emptyViewModel(), ...(response.json<DashboardDataViewModel>() ?? {}) });
    setDataReady(true);
    return '';
  };
  const loadData = async () => {
    if (!(session.isUserLoggedIn === true && session.isUserAmazonConnected === true)) return;
    begin();
    try {
      setError(await requestData());
    } finally {
      end();
    }
  };
  const run = (p: Promise<unknown>, what: string) => {
    p.catch((e) => { setError(errorText(e, what)); });
  };

  const loadPersonTokens = async () => {
    const tokens = (await api.get<PersonTokenViewModel[]>('Authentication/person/tokens')) ?? [];
    setPersonTokens([{ id: ZERO_GUID, region: 'ALL', sellerPartnerId: '', sellerName: 'ALL', isInError: false }, ...tokens]);
  };

  const loadCreditCards = async () => {
    // people eStore Factory bills keep their card there: no "add a card" prompt here
    if (session.isUserLoggedIn === true && session.isUserAmazonConnected === true && !session.esf) {
      const existingCards = (await api.get<PersonCreditCardGridViewModel[]>('Settings/person/cards')) ?? [];
      if (existingCards.length === 0) setShowhide('block');
    }
  };

  useEffect(() => {
    // nothing is requested before the session gate passes (logged in and Amazon connected)
    if (!gated || started.current) return;
    started.current = true;
    // the seller list, the card check and the figures start at once (the figures use "ALL" first); the first failure, in this order, is the message
    begin();
    void (async () => {
      const results = await Promise.allSettled([loadPersonTokens(), loadCreditCards(), requestData()]);
      end();
      const failed = firstFailure(results);
      if (failed) setError(errorText(failed.reason, 'Loading the dashboard'));
      else setError((results[2] as PromiseFulfilledResult<string>).value);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated]);

  // The Blazorise LineChart (aspect ratio 5), cleared and refilled whenever the data was loaded; its code loads in the background.
  const { canvasRef, ready: chartReady } = useEarningsChart(gated, viewModel.chartLables, viewModel.chartDataPoints);
  /** nothing is known yet: placeholders instead of zeros */
  const waiting = !dataReady && isLoading;

  const onTokenChange = (v: string) => {
    setCurrentTokenState(v);
    filterRef.current.token = v;
    run(loadData(), 'Loading the dashboard data');
  };
  const onStartDateChanged = (v: string) => {
    if (v === '') return; // PARITY-DEVIATION: a cleared native date input is ignored
    setStartDate(v);
    filterRef.current.start = v;
    run(loadData(), 'Loading the dashboard data');
  };
  const onEndDateChanged = (v: string) => {
    if (v === '') return;
    setEndDate(v);
    filterRef.current.end = v;
    run(loadData(), 'Loading the dashboard data');
  };

  if (!gated) return <LogOff />;

  // the original's nested ifs: with "ALL" selected only a single account (tokens = ALL + 1) shows its currency
  const currencySymbol = (): string => {
    if (guidEq(currentToken, ZERO_GUID)) {
      if (personTokens.length === 2) return COUNTRY_CURRENCY[personTokens[1]!.region ?? ''] ?? '';
      return '';
    }
    const region = personTokens.find((t) => guidEq(t.id, currentToken))?.region ?? '';
    return COUNTRY_CURRENCY[region] ?? '';
  };
  const cur = currencySymbol();
  const er = viewModel.expectedRefund;
  const tip: [string, number][] = [['Shipments', er.shipments], ['Lost', er.lost], ['Damaged', er.damaged], ['Disposed', er.disposed], ['Missing', er.missing], ['Underpaid', er.underpaid], ['Fees', er.fee]];

  return (
    <>
      <PageHeader title="Dashboard" subtitle="Expected refunds and reimbursements for the selected seller account and period." />

      <div className="ui-card ui-toolbar">
        <div className="ui-field ui-field-sm">
          <label className="ui-label" htmlFor="dash-start">Start</label>
          <input id="dash-start" type="date" className="form-control" value={startDate} onChange={(e) => onStartDateChanged(e.target.value)} />
        </div>
        <div className="ui-field ui-field-sm">
          <label className="ui-label" htmlFor="dash-end">End</label>
          <input id="dash-end" type="date" className="form-control" value={endDate} onChange={(e) => onEndDateChanged(e.target.value)} />
        </div>
        <TokenSelect label="Merchant" tokens={personTokens} value={currentToken} onChange={onTokenChange} loading={isLoading && personTokens.length === 0} />
      </div>

      <ErrorBanner message={error} />
      <TopProgress active={isLoading} />

      <div className="ui-stats">
        <StatCard loading={waiting} label="Expected Refund" value={er.total} prefix={cur} icon="fa-hand-holding-usd"
          extra={(
            <span className="ui-info">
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

      <Modal open={showhide === 'block'} title="Do you want us to work on your refund claims?" onClose={() => setShowhide('none')}
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setShowhide('none')}>Close</button>
            <Link to="/settings" className="btn btn-primary">Authorize Card</Link>
          </>
        )}>
        <p>Please connect your card to enable our team to work on your reimbursements efficiently. This is a secure process and ensures uninterrupted service.</p>
      </Modal>
    </>
  );
}
