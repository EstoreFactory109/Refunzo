import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { StatusCard } from '../ui/StatusCard';
import { errorMessage, request } from '../lib/apiErrors';
import type { ConsentUrlViewModel } from '../types/wire';
import { hardNavigate, isNullOrWhiteSpace, parseQuery, queryFirstOrNull, usePageTitle } from './authHelpers';

export const REDIRECT_MISSING_VALUES = 'The link from Amazon is incomplete. Please start the authorisation again from the Amazon Appstore.';

/** Redirect.razor ("/redirect"): Amazon App Store entry point. Posts the three Amazon query values and sends the browser to the returned url. */
export default function Redirect() {
  usePageTitle();
  const { search } = useLocation();
  const started = useRef(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (started.current) return; // (StrictMode double effect: the original page initialised once)
    started.current = true;
    const q = parseQuery(search);
    const amazonCallbackUri = queryFirstOrNull(q, 'amazon_callback_uri');
    const amazonState = queryFirstOrNull(q, 'amazon_state');
    const sellingPartnerId = queryFirstOrNull(q, 'selling_partner_id');
    if (amazonCallbackUri === null || amazonState === null || sellingPartnerId === null) {
      setError(REDIRECT_MISSING_VALUES);
      return;
    }
    request<ConsentUrlViewModel>('POST', 'Authentication/redirect/request', { amazonCallbackUrl: amazonCallbackUri, amazonState, sellerPartnerId: sellingPartnerId })
      .then((urlResponse) => {
        if (urlResponse !== null && !isNullOrWhiteSpace(urlResponse.url)) hardNavigate(urlResponse.url);
        else setError('Something went wrong.');
      })
      .catch((e: unknown) => { console.error(e); setError(errorMessage(e)); });
  }, [search]);

  if (error !== '') {
    return (
      <StatusCard tone="error" title="We could not continue" actions={<Link to="/" className="btn btn-primary">Back to sign in</Link>}>
        <p role="alert">{error}</p>
      </StatusCard>
    );
  }
  return <StatusCard tone="loading" title="Connecting to Amazon…">Please wait, you will be sent to Amazon in a moment.</StatusCard>;
}
