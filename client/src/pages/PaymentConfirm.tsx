import { useEffect, useRef, useState } from 'react';
import { errorMessage, request } from '../lib/apiErrors';
import { StatusCard } from '../ui/StatusCard';

/** QueryHelpers.ParseQuery(...).TryGetValue(key): case-insensitive key, the first value (undefined when the key is absent) */
function queryValue(search: string, key: string): string | undefined {
  for (const [k, v] of new URLSearchParams(search)) if (k.toLowerCase() === key.toLowerCase()) return v;
  return undefined;
}

/** PaymentConfirm.razor (/paymentconfirm, no layout): the Stripe return_url page. It stores the card, then says so (or says why not) and asks the user to sign in again. */
export default function PaymentConfirm() {
  const done = useRef(false);
  const hasReturn = queryValue(window.location.search, 'payment_intent') !== undefined && queryValue(window.location.search, 'payment_intent_client_secret') !== undefined;
  const [state, setState] = useState<'saving' | 'saved' | 'failed'>('saving');
  const [error, setError] = useState('');

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const intent = queryValue(window.location.search, 'payment_intent');
    const client = queryValue(window.location.search, 'payment_intent_client_secret');
    if (intent === undefined || client === undefined) return; // not a Stripe return: nothing to store

    // the server takes the person and the Stripe customer from the session; only the two Stripe values are sent
    request('POST', 'settings/store/credit/card', { paymentIntentId: intent, clientSecretId: client })
      .then(() => setState('saved'))
      .catch((e: unknown) => { console.error(e); setError(errorMessage(e, 'Your payment method could not be stored. Please log in and add it again.')); setState('failed'); });
  }, []);

  const signIn = <a className="btn btn-primary" href="/app">Go to sign in</a>;
  if (!hasReturn) return <StatusCard tone="info" title="Nothing to confirm here" actions={signIn}>This page is where you land after adding a card. You can sign in to continue.</StatusCard>;
  if (state === 'saving') return <StatusCard tone="loading" title="Saving your card…">Please wait a moment.</StatusCard>;
  if (state === 'failed') return <StatusCard tone="error" title="Your card was not saved" actions={signIn}><p role="alert">{error}</p></StatusCard>;
  return (
    <StatusCard tone="success" title="Payment method added" actions={signIn}>
      <p>Thank you! Your Payment Method is successfully added to Refunzo.</p>
      <p>We really appreciate your business. Unfortunately, due to security reasons you will have to sign in again.</p>
    </StatusCard>
  );
}
