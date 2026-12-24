import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOff } from '../components/LogOff';
import { BusyButton } from '../ui/BusyButton';
import { firstFailure } from '../lib/parallel';
import { useSession } from '../state/session';
import type { AmazonRegionViewModel, CommonBooleanResult, ConsentUrlViewModel } from '../types/wire';
import { errorMessage, request } from '../lib/apiErrors';
import { navigateExternal } from '../lib/externalNav';
import { V_OK, ValidationError, hardNavigate, isNullOrWhiteSpace, usePageTitle, vError, vStatus, validateAll, type VResult } from './authHelpers';
import { Logo } from '../ui/Logo';
import { Notice } from '../ui/Notice';
import { SearchableSelect } from '../ui/SearchableSelect';

type RegionOption = Pick<AmazonRegionViewModel, 'region' | 'visibleName'>;

/** Home.razor ("/home"): connect an Amazon account (region picker -> consent url). Needs a logged-in session, otherwise <LogOff />. */
function validateRegion(reg: string): VResult {
  // the placeholder option has the empty value: nothing chosen yet
  return isNullOrWhiteSpace(reg) ? vError('Please select a region!') : V_OK;
}

export default function Home() {
  usePageTitle();
  const session = useSession();
  const navigate = useNavigate();
  const loggedIn = session.isUserLoggedIn === true;
  /** Connect Amazon was pressed */
  const [isLoading, setIsLoading] = useState(false);
  /** the region list is on its way */
  const [loadingRegions, setLoadingRegions] = useState(loggedIn);
  const [region, setRegion] = useState('');
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [v, setV] = useState<VResult | undefined>(undefined);
  const [errorText, setErrorText] = useState('');
  const started = useRef(false);
  // Signed in through eStore Factory: Amazon is connected there, once for every tool (SellerQI passes the connection on to Refunzo
  // and BidBison). Refunzo's own form would make a second connection the other tools never get. Same page as Settings' "Manage".
  const esfAmazonUrl = session.esf?.accountUrl ? `${session.esf.accountUrl.replace(/#.*$/, '')}#amazon` : null;
  useEffect(() => {
    if (loggedIn && esfAmazonUrl) navigateExternal(esfAmazonUrl);
  }, [loggedIn, esfAmazonUrl]);

  // OnInitializedAsync, but only once the session gate passes (a logged-out visitor is sent to the login page without any API call)
  useEffect(() => {
    if (!loggedIn || esfAmazonUrl || started.current) return;
    started.current = true;
    // the regions and the "is the sign-up complete" check start at once; a complete sign-up goes on to the dashboard
    void Promise.allSettled([
      request<RegionOption[]>('GET', 'Authentication/regions/all').then((apiResult) => { if (apiResult !== null) setRegions([{ region: '', visibleName: 'Please select a region...' }, ...apiResult]); }),
      request<CommonBooleanResult>('GET', 'Authentication/login/is/complete').then((toRedirect) => { if (toRedirect !== null && toRedirect.result === true) navigate('/dashboard'); }),
    ]).then((results) => {
      const failed = firstFailure(results);
      if (failed) { console.error(failed.reason); setErrorText(errorMessage(failed.reason)); }
      setLoadingRegions(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn]);

  const connectAmazon = () => {
    setIsLoading(true);
    setErrorText('');
    (async () => {
      if (await validateAll([['region', () => validateRegion(region)]], (p) => setV(p.region))) {
        const urlResponse = await request<ConsentUrlViewModel>('GET', 'Authentication/consent/url?region=' + encodeURIComponent(region));
        if (urlResponse !== null) hardNavigate(urlResponse.url);
      }
    })()
      .catch((e: unknown) => { console.error(e); setErrorText(errorMessage(e)); })
      .finally(() => setIsLoading(false));
  };

  if (session.isUserLoggedIn !== true) return <LogOff />;

  if (esfAmazonUrl) {
    return (
      <div className="ui-auth">
        <div className="ui-auth-card is-onboard">
          <Link to="/logout" className="btn btn-link ui-auth-corner">Log out</Link>
          <Logo width="150px" className="ui-auth-logo" />
          <span className="rf-oauth-icon" aria-hidden="true"><i className="fab fa-amazon" /></span>
          <h1 className="ui-auth-title">Connect your Amazon account</h1>
          <p className="ui-auth-sub">Your Amazon accounts are connected on eStore Factory, once for every tool. Taking you there now.</p>
          <button type="button" className="btn btn-primary w-100 rf-amazon-btn" onClick={() => navigateExternal(esfAmazonUrl)}>Connect on eStore Factory</button>
        </div>
      </div>
    );
  }

  return (
    <div className="ui-auth">
      <div className="ui-auth-card is-onboard">
        <Link to="/logout" className="btn btn-link ui-auth-corner">Log out</Link>
        <Logo width="150px" className="ui-auth-logo" />
        <span className="rf-oauth-icon" aria-hidden="true"><i className="fab fa-amazon" /></span>
        <h1 className="ui-auth-title">Connect your Amazon account</h1>
        <p className="ui-auth-sub">One last step: link your seller account so we can start looking for your refunds.</p>
        <ol className="ui-howto">
          <li>Choose the Amazon marketplace of your seller account.</li>
          <li>Sign in to Amazon and approve access (you leave this page for a moment).</li>
          <li>You come back here and we start finding your refunds.</li>
        </ol>
        <Notice tone="info" static>Please note, it may take up to 48 hours before your data starts appearing for any account you add.</Notice>
        <form onSubmit={(e) => { e.preventDefault(); connectAmazon(); }} noValidate>
          <div className="ui-fieldrow">
            <label className="ui-label" htmlFor="home-region">Marketplace</label>
            {/* Validations is in Auto mode here: the status is evaluated whenever the selection changes */}
            <SearchableSelect ariaLabel="Region" disabled={loadingRegions} status={vStatus(v)} placeholder="Please select a region..." searchPlaceholder="Search regions…" value={region}
              onChange={(r) => { setRegion(r); setV(validateRegion(r)); }}
              options={regions.filter((r) => (r.region ?? '') !== '').map((r) => ({ value: r.region ?? '', label: r.visibleName ?? '' }))} />
            <ValidationError result={v} />
          </div>
          {errorText !== '' && <Notice tone="error">{errorText}</Notice>}
          <BusyButton type="submit" className="btn btn-primary w-100 rf-amazon-btn" busy={isLoading} disabled={loadingRegions}>Connect Amazon</BusyButton>
        </form>
      </div>
    </div>
  );
}
