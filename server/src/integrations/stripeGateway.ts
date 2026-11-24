import Stripe from 'stripe';
import type { StripeGateway, StripePaymentMethod } from '../repositories/support.js';

/** What the controllers need on top of the data layer's StripeGateway. */
export interface StripeApi extends StripeGateway {
  /** PaymentIntentService.Create: always 50 usd-cents, setup_future_usage=off_session, automatic payment methods (PARITY-QUIRK 28). */
  createPaymentIntent(customerId: string): Promise<{ clientSecret: string | null }>;
}

export function createStripeApi(secretKey: string, injected?: Stripe): StripeApi {
  // built on first use: a missing key only fails when a Stripe call is made, like StripeConfiguration.ApiKey = null in .NET
  let created: Stripe | undefined = injected;
  const lazy = () => (created ??= new Stripe(secretKey));
  const client = new Proxy({} as Stripe, { get: (_t, prop) => (lazy() as never as Record<string | symbol, unknown>)[prop] });
  return {
    async createCustomer(opts) {
      const c = await client.customers.create({ name: opts.name, email: opts.email, description: opts.description });
      return { id: c.id };
    },
    async getPaymentIntent(id) {
      const pi = await client.paymentIntents.retrieve(id);
      const pm = pi.payment_method;
      return { paymentMethodId: pm === null ? null : typeof pm === 'string' ? pm : pm.id };
    },
    async getPaymentMethod(id): Promise<StripePaymentMethod | null> {
      const m = await client.paymentMethods.retrieve(id);
      return {
        type: m.type,
        card: m.card ? { last4: m.card.last4, expMonth: m.card.exp_month, expYear: m.card.exp_year, brand: m.card.brand, country: m.card.country ?? null } : null,
        usBankAccount: m.us_bank_account ? { last4: m.us_bank_account.last4 ?? '', accountType: m.us_bank_account.account_type ?? null, bankName: m.us_bank_account.bank_name ?? null } : null,
      };
    },
    async attachPaymentMethod(paymentMethodId, customerId) {
      await client.paymentMethods.attach(paymentMethodId as string, { customer: customerId });
    },
    async createPaymentIntent(customerId) {
      const pi = await client.paymentIntents.create({
        amount: 50, currency: 'usd', customer: customerId, setup_future_usage: 'off_session', automatic_payment_methods: { enabled: true },
      });
      return { clientSecret: pi.client_secret };
    },
  };
}
