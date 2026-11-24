import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { personCreditCards } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendNotifications, newPersonCreditCards, type PersonCreditCards } from '../db/schema/entities.js';
import { newPersonCreditCardGridViewModel, type PersonCreditCardGridViewModel, type StoreCreditCardRequest } from '../models/viewModels.js';
import type { RepoDeps, StripeGateway, StripePaymentMethod } from './support.js';
import type { Repositories } from './index.js';

/** The four card columns StoreCreditCard fills from a Stripe PaymentMethod (card / us_bank_account / link / anything else -> ''). */
function cardFields(card: StripePaymentMethod) {
  const t = card.type;
  const pick = <V>(c: () => V, bank: () => V, link: V, other: V): V => (t === 'card' ? c() : t === 'us_bank_account' ? bank() : t === 'link' ? link : other);
  return {
    last4Digits: pick<string | null>(() => card.card!.last4, () => card.usBankAccount!.last4, 'LINK', ''),
    expiryDate: pick<string | null>(() => `${card.card!.expMonth}/${card.card!.expYear}`, () => card.usBankAccount!.accountType, 'LINK', ''),
    cardBrand: pick<string | null>(() => card.card!.brand, () => card.usBankAccount!.bankName, 'LINK', ''),
    cardCountry: pick<string | null>(() => card.card!.country, () => 'USA', 'LINK', ''),
  };
}

/** PersonCreditCardsDatabase */
export class PersonCreditCardsRepository extends CommonRepository<PersonCreditCards> {
  private readonly stripe: StripeGateway | undefined;
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, personCreditCards, tableMeta.personCreditCards, { now: deps.now });
    this.stripe = deps.stripe;
  }

  private gateway(): StripeGateway {
    if (!this.stripe) throw new Error('Stripe gateway is not configured (STRIPE_SECRET_KEY).');
    return this.stripe;
  }

  /** Real cards only: the blank placeholder row created with the Stripe customer is hidden. */
  async getAllPersonCards(personId: string): Promise<PersonCreditCardGridViewModel[]> {
    const rows = await this.get(
      (p) => p.isActive === true && guidEq(p.personId, personId) && isNullOrWhiteSpace(p.last4Digits) === false,
      and(eq(personCreditCards.personId, personId.toLowerCase()), eq(personCreditCards.isActive, true)),
    );
    return rows.map((p) => newPersonCreditCardGridViewModel({
      id: p.id, personId: p.personId, last4Digits: p.last4Digits, expiryDate: p.expiryDate, cardBrand: p.cardBrand ?? '', cardCountry: p.cardCountry ?? '',
    }));
  }

  /**
   * The person's Stripe customer id. A person with no card row yet gets a Stripe customer created and a placeholder row stored
   * (blank last-4 = "no card yet"); '' when the person does not exist.
   */
  async getCustomerIdFromPerson(personId: string): Promise<string> {
    const cards = await this.get((p) => p.isActive === true && guidEq(p.personId, personId), and(eq(personCreditCards.personId, personId.toLowerCase()), eq(personCreditCards.isActive, true)));
    let customerId = '';
    if (cards.length === 0) {
      const person = await this.repos.persons.getPersonById(personId);
      if (!person) return '';
      const customer = await this.gateway().createCustomer({ name: person.name, email: person.email, description: 'Client for Refunzo' });
      if (customer) customerId = customer.id;
      await this.insert(newPersonCreditCards({
        id: newGuid(), personId, customerStripeId: customerId, paymentIntentId: ' ', paymentClientSecretId: ' ', last4Digits: ' ', expiryDate: ' ', cardBrand: '  ', cardCountry: '  ',
      }), personId);
    } else {
      customerId = cards[0]!.customerStripeId;
    }
    return customerId;
  }

  async storeCreditCard(request: StoreCreditCardRequest): Promise<void> {
    const stripe = this.gateway();
    const intent = await stripe.getPaymentIntent(request.paymentIntentId);
    const card = await stripe.getPaymentMethod(intent.paymentMethodId as string); // a null id fails inside Stripe, as it does in Stripe.net
    await stripe.attachPaymentMethod(intent.paymentMethodId, request.customerId); // attached even if the PaymentMethod lookup returned nothing
    if (!card) return;
    const cards = await this.get((c) => c.isActive === true && c.customerStripeId === request.customerId, and(eq(personCreditCards.customerStripeId, request.customerId), eq(personCreditCards.isActive, true)));
    let finalCard = cards.find((c) => isNullOrWhiteSpace(c.last4Digits));
    const fields = cardFields(card);
    if (!finalCard) {
      finalCard = newPersonCreditCards({
        id: newGuid(), personId: request.personId, customerStripeId: request.customerId, paymentIntentId: request.paymentIntentId,
        paymentClientSecretId: request.clientSecretId, ...fields,
      } as Partial<PersonCreditCards>);
      await this.insert(finalCard, request.personId);
    } else {
      finalCard.paymentIntentId = request.paymentIntentId;
      finalCard.paymentClientSecretId = request.clientSecretId;
      Object.assign(finalCard, fields);
      await this.update(finalCard, request.personId);
    }
    await this.repos.backendNotifications.insertNotification(newBackendNotifications({
      personId: request.personId, region: '', personTokenId: ZERO_GUID, notificationId: finalCard.last4Digits,
      notificationMessage: 'A new credit card has been added by customer with this last 4 digits.', notificationDate: this.nowFn(), isDismissed: false, highlightColor: 1,
    }));
  }
}
