import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useSession } from '../state/session';
import { LogOff } from '../components/LogOff';
import { TopProgress } from '../ui/TopProgress';
import { useActiveNav } from '../components/AuthLayout';
import { navigateExternal } from '../lib/externalNav';
import { errorText } from '../lib/errors';
import { firstFailure } from '../lib/parallel';
import { CardListSkeleton } from '../ui/skeletons';
import { startStripeCheckout } from '../lib/stripeCheckout';
import { ErrorBanner } from '../components/ErrorBanner';
import { Chip } from '../ui/Chip';
import { EmptyState } from '../ui/EmptyState';
import { Notice } from '../ui/Notice';
import { PageHeader } from '../ui/PageHeader';
import { SearchableSelect } from '../ui/SearchableSelect';
import { SegmentedTabs, TabPanel } from '../ui/SegmentedTabs';
import type { AmazonRegionViewModel, ConsentUrlViewModel, PersonCreditCardGridViewModel, PersonTokenViewModel } from '../types/wire';

type Status = 'none' | 'success' | 'error';

/** Settings.razor (/settings): the "Payments" tab (existing cards + Stripe payment element) and the "Add Amazon Accounts" tab (consent flow). */
export default function Settings() {
  useActiveNav('settings');
  const session = useSession();
  const ok = session.isUserLoggedIn === true && session.isUserAmazonConnected === true;
  /** billed by eStore Factory: the card lives there (no Refunzo card form, no $0.50 check) */
  const esf = session.esf ?? null;

  /** the Connect Amazon redirect is running */
  const [isLoading, setIsLoading] = useState(false);
  /** the saved cards are on their way (the Payments tab is the first thing shown) */
  const [cardsLoading, setCardsLoading] = useState(ok && !esf);
  /** the Amazon tab's data (regions, linked accounts) is fetched when that tab is first opened */
  const [amazonLoading, setAmazonLoading] = useState(false);
  const amazonStarted = useRef(false);
  // `?tab=amazonaccount` (from the sidebar search) opens that tab, also when this page is already open
  const [params] = useSearchParams();
  const wantedTab = params.get('tab') === 'amazonaccount' ? 'amazonaccount' : params.get('tab') === 'creditcard' ? 'creditcard' : null;
  const [tab, setTab] = useState<'creditcard' | 'amazonaccount'>(wantedTab ?? 'creditcard');
  useEffect(() => { if (wantedTab) setTab(wantedTab); }, [wantedTab]);
  const [personTokens, setPersonTokens] = useState<PersonTokenViewModel[]>([]);
  const [existingCards, setExistingCards] = useState<PersonCreditCardGridViewModel[]>([]);
  const [regions, setRegions] = useState<AmazonRegionViewModel[]>([]);
  // '' = the "Please select a region..." placeholder option
  const [currentRegion, setCurrentRegion] = useState('');
  const [error, setError] = useState('');
  const [stripeError, setStripeError] = useState('');
  const [regionStatus, setRegionStatus] = useState<Status>('none');
  const [regionError, setRegionError] = useState('');

  useEffect(() => {
    // The original requested everything also when logged out (the page was replaced by LogOff right away); nothing is requested then.
    if (!ok || esf) return;
    let cancelled = false;
    api.get<PersonCreditCardGridViewModel[]>('Settings/person/cards')
      .then((cards) => { if (!cancelled) setExistingCards(cards ?? []); })
      .catch((e) => { if (!cancelled) setError(errorText(e, 'Loading the settings')); })
      .finally(() => { if (!cancelled) setCardsLoading(false); });
    return () => { cancelled = true; };
  }, [ok, esf]);

  // the regions and the linked accounts are only needed on the "Add Amazon Accounts" tab: they load (together) the first time it is opened
  useEffect(() => {
    if (!ok || tab !== 'amazonaccount' || amazonStarted.current) return;
    amazonStarted.current = true;
    setAmazonLoading(true);
    void Promise.allSettled([
      api.get<AmazonRegionViewModel[]>('Authentication/regions/all').then((r) => setRegions(r ?? [])),
      api.get<PersonTokenViewModel[]>('Authentication/person/tokens').then((t) => setPersonTokens(t ?? [])),
    ]).then((results) => {
      const failed = firstFailure(results);
      if (failed) setError(errorText(failed.reason, 'Loading the settings'));
      setAmazonLoading(false);
    });
  }, [ok, tab]);

  // checkout.js ran at load of the page: payment element, submit handler, payment status message. Stripe.js loads asynchronously:
  // wait for it a few seconds, then say that the payment form is not available.
  useEffect(() => {
    if (!ok || esf) return;
    setStripeError('');
    return startStripeCheckout({ onUnavailable: setStripeError });
  }, [ok, esf]);

  /** ValidateRegion: the placeholder (an empty region) is an error */
  const validateRegion = (value: string): { status: Status; text: string } =>
    value.trim() === '' ? { status: 'error', text: 'Please select a region!' } : { status: 'success', text: '' };

  /** GET the consent url (the region is encoded in the query) and go there; a failure or an answer without url shows a message. */
  const consentRedirect = async (region: string) => {
    setError('');
    setIsLoading(true);
    try {
      const urlResponse = await api.get<ConsentUrlViewModel>('Authentication/consent/url?region=' + encodeURIComponent(region));
      if (urlResponse !== null && urlResponse.url !== null && urlResponse.url !== '') navigateExternal(urlResponse.url);
      else setError('The Amazon consent link could not be created. Please try again.');
    } catch (e) {
      setError(errorText(e, 'Connecting Amazon'));
    } finally {
      setIsLoading(false);
    }
  };

  const connectAmazonRegenerate = async (token: PersonTokenViewModel) => {
    setCurrentRegion(token.region ?? '');
    await consentRedirect(token.region ?? '');
  };

  const connectAmazon = async () => {
    const r = validateRegion(currentRegion); // Validations.ValidateAll()
    setRegionStatus(r.status);
    setRegionError(r.text);
    if (r.status !== 'error') await consentRedirect(currentRegion);
  };

  if (!ok) return <LogOff />;

  const regionSelectStatus = regionStatus === 'success' ? 'valid' : regionStatus === 'error' ? 'invalid' : undefined;

  return (
    <>
      <PageHeader title="Integration" subtitle="Manage your Amazon accounts and the card we keep on file." />
      <ErrorBanner message={error} />
      <TopProgress active={isLoading || cardsLoading || amazonLoading} />
      <SegmentedTabs idPrefix="settings" ariaLabel="Integration sections" value={tab} onChange={(k) => setTab(k as 'creditcard' | 'amazonaccount')}
        tabs={[{ key: 'creditcard', label: 'Payments' }, { key: 'amazonaccount', label: 'Add Amazon Accounts' }]} />

      {/* kept in the page while hidden: Stripe mounted its payment element into it */}
      <TabPanel idPrefix="settings" tab="creditcard" value={tab} keepMounted>
        {esf ? (
          <div className="ui-stack">
            {esf.billing.status === 'payment_failed' && (
              <Notice tone="error">
                We could not charge your card for Refunzo's commission, so new data is paused until it is paid.
                {esf.billing.unpaid.map((u) => (
                  <span key={u.invoiceId}> {u.period}: {u.amount.toFixed(2)} {u.currency}{u.hostedUrl ? <> (<a href={u.hostedUrl} target="_blank" rel="noreferrer">pay now</a>)</> : null}.</span>
                ))}
              </Notice>
            )}
            <section className="ui-card ui-card-pad">
              <h3 className="ui-card-title">Your card is on eStore Factory</h3>
              <p>Refunzo's commission is charged to the card you saved on eStore Factory, and your invoices are there too.</p>
              <button type="button" className="btn btn-primary" onClick={() => navigateExternal(esf.accountUrl)}>Manage card and invoices</button>
            </section>
          </div>
        ) : (
        <div className="ui-two-col">
          {cardsLoading && (
            <section className="ui-card ui-card-pad" aria-busy="true">
              <h3 className="ui-card-title">Existing Cards</h3>
              <CardListSkeleton rows={2} />
            </section>
          )}
          {!cardsLoading && existingCards.length > 0 && (
            <section className="ui-card ui-card-pad">
              <h3 className="ui-card-title">Existing Cards</h3>
              <ul className="ui-cardlist">
                {existingCards.map((cd) => (
                  <li key={cd.id}>
                    <i className="fa fa-credit-card" aria-hidden="true" />
                    <span className="ui-cardlist-main">
                      <strong>XXXX-XXXX-XXXX-{cd.last4Digits}</strong>
                      <span>{cd.expiryDate}</span>
                    </span>
                    <Chip tone="neutral" dot={false}>{cd.cardBrand}</Chip>
                    <span className="ui-cardlist-country">{cd.cardCountry}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="ui-card ui-card-pad">
            <h3 className="ui-card-title">Add a New Credit Card</h3>
            <Notice tone="info" static>You will be charged 50 US Cents one time to validate card</Notice>
            <ErrorBanner message={stripeError} />
            <form id="payment-form" className="ui-pay">
              <div id="payment-element">
                {/* Stripe.js injects the Payment Element */}
              </div>
              <button id="submit" className="btn btn-primary w-100" disabled={stripeError !== ''}>
                <div className="spinner hidden" id="spinner"></div>
                <span id="button-text">Pay now</span>
              </button>
              <div id="payment-message" className="hidden"></div>
            </form>
          </section>
        </div>
        )}
      </TabPanel>

      <TabPanel idPrefix="settings" tab="amazonaccount" value={tab}>
        <div className="ui-stack">
          <section className="ui-card ui-card-pad">
            <h3 className="ui-card-title">Already Linked Accounts</h3>
            {amazonLoading ? <CardListSkeleton rows={3} /> : personTokens.length === 0 ? <EmptyState icon="fa-plug" title="No Amazon account linked yet" hint="Connect one with the form next to this list." /> : (
              <div className="ui-grid-scroll">
                <table className="ui-table ui-table-plain">
                  <thead><tr><th>Region</th><th>Seller</th><th>Partner Id</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {personTokens.map((token, i) => (
                      <tr key={i} className={token.isInError ? 'tone-red' : undefined}>
                        <td><Chip tone="neutral" dot={false}>{token.region}</Chip></td>
                        <td>{token.sellerName}</td>
                        <td>{token.sellerPartnerId}</td>
                        <td>{token.isInError ? <Chip tone="red">Needs reconnecting</Chip> : <Chip tone="green">Connected</Chip>}</td>
                        <td className="text-end">
                          {token.isInError && (esf
                            ? <button type="button" className="btn btn-sm btn-primary" onClick={() => navigateExternal(`${esf.accountUrl}#amazon`)}>Reconnect on eStore Factory</button>
                            : <button type="button" className="btn btn-sm btn-primary" onClick={() => { void connectAmazonRegenerate(token); }}>Regenerate Token</button>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {esf ? (
            <section className="ui-card ui-card-pad" style={{ maxWidth: 560 }}>
              <h3 className="ui-card-title">Connect another account</h3>
              <p>Your Amazon accounts are connected on eStore Factory, once for every tool. Add or reconnect a marketplace there and Refunzo gets it too.</p>
              <button type="button" className="btn btn-primary" onClick={() => navigateExternal(`${esf.accountUrl}#amazon`)}>Manage Amazon accounts</button>
            </section>
          ) : (
          <section className="ui-card ui-card-pad" style={{ maxWidth: 560 }}>
            <h3 className="ui-card-title">Connect another account</h3>
            <Notice tone="info" static>
              Please note, it may take up to 48 hours before your data starts appearing for any account you add. You will be redirected to Login page. You will have to login again.
            </Notice>
            <form onSubmit={(e) => { e.preventDefault(); void connectAmazon(); }} noValidate>
              <div className="ui-fieldrow">
                <label className="ui-label" htmlFor="settings-region">Marketplace</label>
                <SearchableSelect ariaLabel="Region" disabled={amazonLoading} placeholder="Please select a region..." searchPlaceholder="Search regions…" status={regionSelectStatus} value={currentRegion}
                  onChange={(v) => {
                    // Validations Mode=Auto: the validator runs when the value changes
                    setCurrentRegion(v);
                    const r = validateRegion(v);
                    setRegionStatus(r.status);
                    setRegionError(r.text);
                  }}
                  options={regions.map((reg) => ({ value: reg.region ?? '', label: reg.visibleName ?? '' }))} />
                {regionStatus === 'error' && <div className="invalid-feedback">{regionError}</div>}
              </div>
              <button type="submit" className="btn btn-primary w-100">Connect Amazon</button>
            </form>
          </section>
          )}
        </div>
      </TabPanel>
    </>
  );
}
