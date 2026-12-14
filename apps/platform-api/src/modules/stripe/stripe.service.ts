import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

@Injectable()
export class StripeService implements OnModuleInit {
  private readonly logger = new Logger(StripeService.name);
  private stripe!: Stripe;
  private enabled = false;

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    const secretKey = this.config.get<string>('stripe.secretKey');
    if (secretKey) {
      this.stripe = new Stripe(secretKey, { apiVersion: '2025-02-24.acacia' });
      this.enabled = true;
      this.logger.log('Stripe client initialized');
    } else {
      this.logger.warn('Stripe secret key not configured — billing features disabled');
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private assertEnabled() {
    if (!this.enabled) {
      throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY to enable billing.');
    }
  }

  async getOrCreateCustomer(opts: {
    teamId: string;
    teamName: string;
    email: string;
    existingCustomerId?: string | null;
  }): Promise<Stripe.Customer> {
    this.assertEnabled();

    if (opts.existingCustomerId) {
      try {
        const customer = await this.stripe.customers.retrieve(opts.existingCustomerId);
        if (!customer.deleted) return customer as Stripe.Customer;
      } catch (e) {
        // Only "not found" means create a new one; a network/5xx blip must not mint a duplicate customer.
        if ((e as { code?: string }).code !== 'resource_missing') throw e;
      }
    }

    const customer = await this.stripe.customers.create({
      name: opts.teamName,
      email: opts.email,
      metadata: { teamId: opts.teamId },
    });

    this.logger.log(`Stripe customer created: ${customer.id} for team ${opts.teamId}`);
    return customer;
  }

  async createProduct(name: string, description?: string): Promise<Stripe.Product> {
    this.assertEnabled();
    return this.stripe.products.create({
      name,
      description: description || undefined,
    });
  }

  async createPrice(opts: {
    productId: string;
    unitAmount: number;
    currency?: string;
    interval?: 'month' | 'year';
  }): Promise<Stripe.Price> {
    this.assertEnabled();
    return this.stripe.prices.create({
      product: opts.productId,
      unit_amount: opts.unitAmount,
      currency: opts.currency || 'usd',
      recurring: { interval: opts.interval || 'month' },
    });
  }

  async updateCustomer(customerId: string, data: {
    name?: string;
    email?: string;
    phone?: string;
    address?: {
      line1?: string;
      line2?: string;
      city?: string;
      state?: string;
      postal_code?: string;
      country?: string;
    };
    metadata?: Record<string, string>;
    tax_id?: string;
  }): Promise<Stripe.Customer> {
    this.assertEnabled();
    const updateData: Stripe.CustomerUpdateParams = {};
    if (data.name) updateData.name = data.name;
    if (data.email) updateData.email = data.email;
    if (data.phone) updateData.phone = data.phone;
    if (data.address) updateData.address = data.address;
    if (data.metadata) updateData.metadata = data.metadata;
    return this.stripe.customers.update(customerId, updateData) as Promise<Stripe.Customer>;
  }

  async addCustomerTaxId(customerId: string, type: string, value: string): Promise<Stripe.TaxId> {
    this.assertEnabled();
    return this.stripe.customers.createTaxId(customerId, {
      type: type as Stripe.TaxIdCreateParams.Type,
      value,
    });
  }

  /**
   * One Stripe invoice for a team's platform AI usage: a single line, charged automatically to `paymentMethodId`.
   * Idempotent on `ref` (our ai_usage_invoices.id): a retry finds the invoice an earlier attempt made (by its
   * metadata) instead of making a second one, and the create calls carry idempotency keys derived from it.
   * Pending invoice items of the customer are left alone (not swept onto this invoice).
   */
  async createAiUsageInvoice(opts: {
    ref: string;
    customerId: string;
    paymentMethodId: string;
    amountCents: number;
    description: string;
    metadata: Record<string, string>;
  }): Promise<{ invoiceId: string; invoiceItemId: string | null; status: string | null }> {
    this.assertEnabled();
    if (!Number.isInteger(opts.amountCents) || opts.amountCents <= 0) {
      throw new Error(`AI usage invoice amount must be a positive number of cents, got ${opts.amountCents}`);
    }
    const metadata = { ...opts.metadata, type: 'ai_usage', ai_usage_invoice_id: opts.ref };

    const recent = await this.stripe.invoices.list({ customer: opts.customerId, limit: 50 });
    let invoice: Stripe.Invoice | undefined = recent.data.find((i) => i.metadata?.ai_usage_invoice_id === opts.ref);
    if (!invoice) {
      invoice = await this.stripe.invoices.create(
        {
          customer: opts.customerId,
          currency: 'usd',
          collection_method: 'charge_automatically',
          auto_advance: true,
          default_payment_method: opts.paymentMethodId,
          pending_invoice_items_behavior: 'exclude',
          description: opts.description,
          metadata,
        },
        { idempotencyKey: `ai-usage-invoice-${opts.ref}` },
      );
    }

    let itemId: string | null = null;
    if (invoice.status === 'draft') {
      const lines = await this.stripe.invoices.listLineItems(invoice.id!, { limit: 10 });
      const existing = lines.data.find((l) => l.metadata?.ai_usage_invoice_id === opts.ref);
      if (existing) {
        itemId = (existing as any).invoice_item ?? null;
      } else {
        const item = await this.stripe.invoiceItems.create(
          {
            customer: opts.customerId,
            invoice: invoice.id!,
            amount: opts.amountCents,
            currency: 'usd',
            description: opts.description,
            metadata,
          },
          { idempotencyKey: `ai-usage-item-${opts.ref}` },
        );
        itemId = item.id;
      }
      invoice = await this.stripe.invoices.finalizeInvoice(invoice.id!, { auto_advance: true });
    }
    this.logger.log(
      `AI usage invoice ${invoice.id} (${invoice.status}) for customer ${opts.customerId}: $${(opts.amountCents / 100).toFixed(2)}`,
    );
    return { invoiceId: invoice.id!, invoiceItemId: itemId, status: invoice.status ?? null };
  }

  async getDefaultPaymentMethod(customerId: string): Promise<Stripe.PaymentMethod | null> {
    this.assertEnabled();
    const customer = await this.stripe.customers.retrieve(customerId, {
      expand: ['invoice_settings.default_payment_method'],
    }) as Stripe.Customer;
    const pm = customer.invoice_settings?.default_payment_method;
    if (typeof pm === 'string') {
      return this.stripe.paymentMethods.retrieve(pm);
    }
    return (pm as Stripe.PaymentMethod) || null;
  }

  async retrievePaymentMethod(paymentMethodId: string): Promise<Stripe.PaymentMethod> {
    this.assertEnabled();
    return this.stripe.paymentMethods.retrieve(paymentMethodId);
  }

  async attachPaymentMethod(customerId: string, paymentMethodId: string): Promise<Stripe.PaymentMethod> {
    this.assertEnabled();
    return this.stripe.paymentMethods.attach(paymentMethodId, { customer: customerId });
  }

  async setDefaultPaymentMethod(customerId: string, paymentMethodId: string): Promise<void> {
    this.assertEnabled();
    await this.stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
    this.logger.log(`Default payment method set for customer ${customerId}`);
  }

  /**
   * Exercises every link the card form depends on, without charging anyone.
   * Each check returns undefined when healthy, or a one-line problem.
   */
  async probeChannels(publishableKey: string): Promise<Array<{ check: string; problem?: string }>> {
    this.assertEnabled();
    const run = async (check: string, fn: () => Promise<string | undefined>) => {
      try {
        return { check, problem: await fn() };
      } catch (e) {
        return { check, problem: (e as Error).message };
      }
    };
    return Promise.all([
      run('account', async () => {
        const acct = await this.stripe.accounts.retrieve();
        return acct.charges_enabled ? undefined : 'Stripe account has charges disabled';
      }),
      run('webhook', async () => {
        const { data } = await this.stripe.webhookEndpoints.list({ limit: 100 });
        return data.some((w) => w.status === 'enabled' && w.url.includes('/billing/webhook'))
          ? undefined
          : 'no enabled webhook endpoint for /billing/webhook';
      }),
      run('card-form', async () => {
        if (!publishableKey) return 'publishable key is not configured for the probe';
        // The browser's exact call: it fails when the two keys belong to different accounts or modes.
        const si = await this.stripe.setupIntents.create({
          payment_method_types: ['card'],
          usage: 'off_session',
          metadata: { probe: 'basefyio' },
        });
        try {
          const res = await fetch(
            `https://api.stripe.com/v1/setup_intents/${si.id}?client_secret=${encodeURIComponent(si.client_secret ?? '')}`,
            { headers: { Authorization: `Bearer ${publishableKey}` } },
          );
          return res.ok ? undefined : `publishable key cannot read a SetupIntent the secret key created (HTTP ${res.status})`;
        } finally {
          await this.stripe.setupIntents.cancel(si.id).catch(() => undefined);
        }
      }),
    ]);
  }

  /** Create a SetupIntent for collecting card details */
  async createSetupIntent(customerId: string): Promise<Stripe.SetupIntent> {
    this.assertEnabled();
    return this.stripe.setupIntents.create({
      customer: customerId,
      payment_method_types: ['card'],
    });
  }


  /** Detach a payment method */
  async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    this.assertEnabled();
    await this.stripe.paymentMethods.detach(paymentMethodId);
  }

  /** List the cards saved on a customer (newest first, as the processor returns them). */
  async listPaymentMethods(customerId: string): Promise<Stripe.PaymentMethod[]> {
    this.assertEnabled();
    const result = await this.stripe.paymentMethods.list({
      customer: customerId,
      type: 'card',
      limit: 100,
    });
    return result.data;
  }

  /** Pay an open processor-hosted invoice with a saved card. */
  async payInvoice(invoiceId: string, paymentMethodId: string): Promise<Stripe.Invoice> {
    this.assertEnabled();
    return this.stripe.invoices.pay(invoiceId, { payment_method: paymentMethodId, off_session: true });
  }

  async createCheckoutSession(opts: {
    customerId: string;
    priceId: string;
    teamId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<Stripe.Checkout.Session> {
    this.assertEnabled();

    const session = await this.stripe.checkout.sessions.create({
      customer: opts.customerId,
      mode: 'subscription',
      payment_method_collection: 'always',
      line_items: [{ price: opts.priceId, quantity: 1 }],
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      metadata: { teamId: opts.teamId },
      subscription_data: {
        metadata: { teamId: opts.teamId },
      },
    });

    this.logger.log(`Checkout session created: ${session.id} for team ${opts.teamId}`);
    return session;
  }

  async createPortalSession(opts: {
    customerId: string;
    returnUrl: string;
  }): Promise<Stripe.BillingPortal.Session> {
    this.assertEnabled();

    return this.stripe.billingPortal.sessions.create({
      customer: opts.customerId,
      return_url: opts.returnUrl,
    });
  }

  async getSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    this.assertEnabled();
    return this.stripe.subscriptions.retrieve(subscriptionId);
  }

  async cancelSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    this.assertEnabled();
    return this.stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
    });
  }

  async resumeSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    this.assertEnabled();
    return this.stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: false,
    });
  }

  async changeSubscriptionPlan(
    subscriptionId: string,
    newPriceId: string,
  ): Promise<Stripe.Subscription> {
    this.assertEnabled();

    const subscription = await this.stripe.subscriptions.retrieve(subscriptionId);
    const itemId = subscription.items.data[0]?.id;
    if (!itemId) throw new Error('No subscription item found');

    return this.stripe.subscriptions.update(subscriptionId, {
      items: [{ id: itemId, price: newPriceId }],
      proration_behavior: 'none',
    });
  }

  async previewPlanChangeProration(
    subscriptionId: string,
    newPriceId: string,
  ): Promise<Stripe.UpcomingInvoice> {
    this.assertEnabled();

    const subscription = await this.stripe.subscriptions.retrieve(subscriptionId);
    const itemId = subscription.items.data[0]?.id;
    if (!itemId) throw new Error('No subscription item found');

    return this.stripe.invoices.retrieveUpcoming({
      customer: subscription.customer as string,
      subscription: subscriptionId,
      subscription_items: [{ id: itemId, price: newPriceId }],
      subscription_proration_behavior: 'create_prorations',
    } as Stripe.InvoiceRetrieveUpcomingParams);
  }

  async listInvoices(customerId: string, limit = 20): Promise<Stripe.Invoice[]> {
    this.assertEnabled();
    const result = await this.stripe.invoices.list({
      customer: customerId,
      limit,
    });
    return result.data;
  }

  constructWebhookEvent(rawBody: Buffer, signature: string): Stripe.Event {
    this.assertEnabled();
    const webhookSecret = this.config.get<string>('stripe.webhookSecret');
    if (!webhookSecret) {
      throw new Error('Stripe webhook secret not configured');
    }
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }

  getClient(): Stripe {
    this.assertEnabled();
    return this.stripe;
  }

  /**
   * Create and confirm a payment intent immediately (prepaid model)
   */
  async createPaymentIntent(opts: {
    amount: number;
    currency: string;
    customerId: string;
    paymentMethodId: string;
    metadata?: Record<string, string>;
  }): Promise<Stripe.PaymentIntent> {
    this.assertEnabled();

    const paymentIntent = await this.stripe.paymentIntents.create({
      amount: opts.amount,
      currency: opts.currency,
      customer: opts.customerId,
      payment_method: opts.paymentMethodId,
      off_session: true,
      confirm: true,
      metadata: opts.metadata || {},
    });

    this.logger.log(
      `Payment intent created: ${paymentIntent.id} for customer ${opts.customerId} ($${(opts.amount / 100).toFixed(2)})`,
    );

    return paymentIntent;
  }

  /**
   * Retry a failed payment intent with the same or updated payment method
   */
  async retryPaymentIntent(
    paymentIntentId: string,
    paymentMethodId?: string,
  ): Promise<Stripe.PaymentIntent> {
    this.assertEnabled();

    const updateData: Stripe.PaymentIntentUpdateParams = {};
    if (paymentMethodId) {
      updateData.payment_method = paymentMethodId;
    }

    await this.stripe.paymentIntents.update(paymentIntentId, updateData);
    return this.stripe.paymentIntents.confirm(paymentIntentId, {
      off_session: true,
    });
  }
}
