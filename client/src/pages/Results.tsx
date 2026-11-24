import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { StatusCard } from '../ui/StatusCard';
import { messageForStatus } from '../lib/apiErrors';
import { APP_STORE_GUID, ZERO_GUID, isNullOrWhiteSpace, parseQuery, queryFirstOrNull, readGuid, sameGuid, usePageTitle } from './authHelpers';

export const RESULTS_MISSING_VALUES = 'The answer from Amazon is incomplete. Please connect your Amazon account again.';
export const RESULTS_FAILED = 'Your Amazon account could not be connected. Please try again.';

/** Results.razor ("/results"): Amazon authorisation callback. Exchanges the code for tokens, then goes to "/" (App Store flow) or "/confirmation". */
export default function Results() {
  usePageTitle();
  const { search } = useLocation();
  const navigate = useNavigate();
  const started = useRef(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (started.current) return; // must run once: the authorisation code can only be exchanged once
    started.current = true;
    const q = parseQuery(search);
    const spapiOauthCode = queryFirstOrNull(q, 'spapi_oauth_code');
    const authState = queryFirstOrNull(q, 'state');
    const sellingPartnerId = queryFirstOrNull(q, 'selling_partner_id');
    if (isNullOrWhiteSpace(spapiOauthCode) || authState === null || sellingPartnerId === null) {
      setError(RESULTS_MISSING_VALUES);
      return;
    }
    void (async () => {
      const response = await api.send('POST', 'Authentication/generate/token', { spApiAuthCode: spapiOauthCode, state: authState, sellingPartnerId });
      if (!response.ok) {
        setError(messageForStatus(response.status, response.text, RESULTS_FAILED));
        return;
      }
      const guid = readGuid(response);
      if (sameGuid(guid, APP_STORE_GUID)) navigate('/');
      else if (guid === ZERO_GUID) navigate('/confirmation');
      else setError(RESULTS_FAILED);
    })().catch((e: unknown) => { console.error(e); setError(RESULTS_FAILED); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error !== '') {
    return (
      <StatusCard tone="error" title="Your Amazon account was not connected"
        actions={<><Link to="/home" className="btn btn-primary">Try again</Link><Link to="/" className="btn btn-secondary">Back to sign in</Link></>}>
        <p role="alert">{error}</p>
      </StatusCard>
    );
  }
  return <StatusCard tone="loading" title="Finishing the connection…">Please wait while we link your Amazon account.</StatusCard>;
}
