/**
 * Port of Client/wwwroot/vendor/stripe/checkout.js. Talks to `window.Stripe` (Stripe.js is added by src/thirdParty.ts).
 * The original ran at script load against the DOM of the Settings page (#payment-form, #payment-element, #submit, #spinner, #button-text,
 * #payment-message); `startStripeCheckout()` does the same once those elements are rendered and returns a cleanup function. It waits for
 * Stripe.js (which loads asynchronously) instead of throwing when `window.Stripe` is not there yet.
 */
import { apiUrl } from '../api/client';
import { ensureStripe } from '../thirdParty';

interface StripeError { type: string; message?: string }
interface StripeElement { mount(selector: string): void; destroy?(): void }
interface StripeElements { create(type: 'payment', options: { layout: string }): StripeElement }
interface PaymentIntentLike { status: string }
export interface StripeLike {
  elements(options: { appearance: { theme: string; variables?: Record<string, string> }; clientSecret: string | null }): StripeElements;
  confirmPayment(args: { elements: StripeElements; confirmParams: { return_url: string } }): Promise<{ error?: StripeError }>;
  retrievePaymentIntent(clientSecret: string): Promise<{ paymentIntent: PaymentIntentLike }>;
}
declare global {
  interface Window { Stripe?: (publishableKey: string) => StripeLike }
}

// This is your test publishable API key.   (comment of the original; the key below is copied verbatim from it)
/** Publishable (public) key. The original hard-codes it; set VITE_STRIPE_PUBLISHABLE_KEY at build time to change it without touching code. */
const PUBLISHABLE_KEY: string = (import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined) ?? 'pk_live_51NQrXZLOwYZc7CZ3qkNVghLLAkB8zlZ6FzrNDqPPQWjoCG3jXfCHg2GtfDrcvW5fmNZvgJOBuVG7eqxsLllwgXxx00LJhG5632';

// The items the customer wants to buy
const items = [{ id: 'verification' }];

export const STRIPE_UNAVAILABLE = 'The payment form could not be loaded. Please check your connection and reload the page.';

/**
 * Starts the checkout as soon as Stripe.js is there (it is added on idle after the first paint; `ensureStripe()` loads it right away when the card form is
 * needed earlier). When it has not arrived after `timeoutMs`, or fails to load, `onUnavailable` gets a readable message. Returns the cleanup function
 * (stops waiting, or tears the checkout down).
 */
export function startStripeCheckout({ onUnavailable, timeoutMs = 5000 }: { onUnavailable: (message: string) => void; timeoutMs?: number }): () => void {
  let cancelled = false;
  let stop: (() => void) | undefined;
  const timer = setTimeout(() => { if (!cancelled && !stop) { cancelled = true; onUnavailable(STRIPE_UNAVAILABLE); } }, timeoutMs);
  ensureStripe().then(() => {
    if (cancelled) return;
    clearTimeout(timer);
    const factory = window.Stripe;
    if (typeof factory === 'function') stop = initStripeCheckout(factory);
    else onUnavailable(STRIPE_UNAVAILABLE);
  }).catch(() => {
    if (cancelled) return;
    clearTimeout(timer);
    onUnavailable(STRIPE_UNAVAILABLE);
  });
  return () => {
    cancelled = true;
    clearTimeout(timer);
    stop?.();
  };
}

export function initStripeCheckout(factory: (publishableKey: string) => StripeLike): () => void {
  const form = document.querySelector('#payment-form') as HTMLFormElement | null;
  if (!form) return () => undefined; // the page is not (or no longer) rendered
  const stripe = factory(PUBLISHABLE_KEY);

  let elements: StripeElements;
  let paymentElement: StripeElement | undefined;
  let cancelled = false;

  initialize().catch(() => { if (!cancelled) showMessage('The payment form could not be prepared. Please reload the page.', 0); });
  checkStatus().catch(() => { if (!cancelled) showMessage('Something went wrong.'); });

  form.addEventListener('submit', handleSubmit);

  // Fetches a payment intent and captures the client secret
  async function initialize() {
    const response = await fetch(apiUrl('settings/create/payment/intent'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    });
    if (!response.ok) throw new Error(`payment intent: status ${response.status}`);
    const { clientSecret } = await response.json();
    if (cancelled) return; // (React only) the page was left, or re-mounted, while the request was running

    // Stripe draws the payment element in its own iframe: only these options style it. Dark, with the app's red accent and surface colours.
    const appearance = {
      theme: 'night',
      variables: { colorPrimary: '#e5484d', colorBackground: '#1b1b1e', colorText: '#f2f2f3', colorDanger: '#ff8387', fontFamily: 'Nunito, system-ui, sans-serif', borderRadius: '10px' },
    };
    elements = stripe.elements({ appearance, clientSecret });

    const paymentElementOptions = {
      layout: 'tabs',
    };

    paymentElement = elements.create('payment', paymentElementOptions);
    paymentElement.mount('#payment-element');
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    setLoading(true);

    try {
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: {
          // the payment completion page on the address this page was opened on (the app moves between addresses)
          return_url: `${window.location.origin}/app/paymentconfirm`,
        },
      });
      // This point will only be reached if there is an immediate error when confirming the payment. Otherwise, your customer will be redirected
      // to your `return_url`.
      const error = result?.error;
      if (error && (error.type === 'card_error' || error.type === 'validation_error')) {
        showMessage(error.message ?? 'An unexpected error occurred.');
      } else if (error) {
        showMessage('An unexpected error occurred.');
      }
    } catch {
      showMessage('An unexpected error occurred.');
    } finally {
      setLoading(false);
    }
  }

  // Fetches the payment intent status after payment submission
  async function checkStatus() {
    const clientSecret = new URLSearchParams(window.location.search).get('payment_intent_client_secret');

    if (!clientSecret) {
      return;
    }

    const { paymentIntent } = await stripe.retrievePaymentIntent(clientSecret);

    switch (paymentIntent.status) {
      case 'succeeded':
        showMessage('Payment succeeded!');
        break;
      case 'processing':
        showMessage('Your payment is processing.');
        break;
      case 'requires_payment_method':
        showMessage('Your payment was not successful, please try again.');
        break;
      default:
        showMessage('Something went wrong.');
        break;
    }
  }

  return () => {
    cancelled = true;
    form.removeEventListener('submit', handleSubmit);
    try { paymentElement?.destroy?.(); } catch { /* the element was already removed with the page */ }
  };
}

// ------- UI helpers -------

/** Shows the message; it disappears after `hideAfterMs` (4 s as in the original; 0 = stays). */
function showMessage(messageText: string, hideAfterMs = 4000): void {
  const messageContainer = document.querySelector('#payment-message') as HTMLElement | null;
  if (!messageContainer) return; // (React only) the page was left meanwhile

  messageContainer.classList.remove('hidden');
  messageContainer.textContent = messageText;

  if (hideAfterMs > 0) setTimeout(function () {
    messageContainer.classList.add('hidden');
    messageContainer.textContent = '';
  }, 4000);
}

// Show a spinner on payment submission
function setLoading(isLoading: boolean): void {
  const submit = document.querySelector('#submit') as HTMLButtonElement | null;
  const spinner = document.querySelector('#spinner') as HTMLElement | null;
  const text = document.querySelector('#button-text') as HTMLElement | null;
  if (!submit || !spinner || !text) return; // the page was left meanwhile
  if (isLoading) {
    // Disable the button and show a spinner
    submit.disabled = true;
    spinner.classList.remove('hidden');
    text.classList.add('hidden');
  } else {
    submit.disabled = false;
    spinner.classList.add('hidden');
    text.classList.remove('hidden');
  }
}
