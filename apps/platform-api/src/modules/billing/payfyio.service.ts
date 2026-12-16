import { Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';

export const PAYFYIO_API_BASE = 'https://api.payfyio.com';

/** Payment statuses that mean money is taken or about to be: a new checkout for the same order is refused. */
export const PAYFYIO_BLOCKING_STATUSES = ['succeeded', 'processing', '3ds_pending', 'needs_review', 'authorized'];

/** Signed webhooks older than this are refused (replay protection). */
const SIGNATURE_TOLERANCE_SECONDS = 300;
const REQUEST_TIMEOUT_MS = 10_000;

export interface PayfyioPayment {
  id: string;
  orderId: string;
  status: string;
}

export interface PayfyioWebhookEvent {
  id: string;
  type: string;
  createdAt?: string;
  data?: {
    paymentId?: string;
    externalId?: string;
    providerType?: string;
    amount?: string;
    currency?: string;
    orderId?: string;
    status?: string;
  };
}

/**
 * Payfyio Cloud (hosted checkout) over plain fetch. The feature exists only when
 * the secret key, the public checkout id and the webhook secret are all set.
 * Secrets are never logged.
 */
@Injectable()
export class PayfyioService {
  private readonly logger = new Logger(PayfyioService.name);

  private get secretKey() {
    return (process.env.PAYFYIO_SECRET_KEY || '').trim();
  }
  get publicId() {
    return (process.env.PAYFYIO_PUBLIC_ID || '').trim();
  }
  private get webhookSecret() {
    return (process.env.PAYFYIO_WEBHOOK_SECRET || '').trim();
  }

  isEnabled(): boolean {
    return !!this.secretKey && !!this.publicId && !!this.webhookSecret;
  }

  /** Cents to Payfyio's major-unit string, e.g. 2500 -> "25.00" (two-decimal currencies only). */
  static formatAmount(cents: number): string {
    return (cents / 100).toFixed(2);
  }

  private async call(path: string, method: 'GET' | 'POST', body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> {
    const res = await fetch(`${PAYFYIO_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
        'User-Agent': 'basefyio-platform-api',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      this.logger.warn(`Payfyio ${method} ${path.split('?')[0]} failed (${res.status}): ${detail.slice(0, 300)}`);
      throw Object.assign(new Error(`Payfyio request failed (${res.status})`), { status: res.status, detail });
    }
    return res.json();
  }

  /** Every payment Payfyio holds for one order id (follows the cursor, bounded). */
  async listPayments(orderId: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<PayfyioPayment[]> {
    const all: PayfyioPayment[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const qs = new URLSearchParams({ orderId });
      if (cursor) qs.set('cursor', cursor);
      const json: any = await this.call(`/api/v1/payments?${qs.toString()}`, 'GET', undefined, timeoutMs);
      all.push(...((json?.payments as PayfyioPayment[]) ?? []));
      cursor = json?.nextCursor || null;
      if (!cursor) break;
    }
    return all;
  }

  async createSessionToken(p: {
    amountCents: number;
    currency: string;
    orderId: string;
    returnUrl?: string;
  }): Promise<{ sessionToken: string; expiresAt?: string }> {
    const body = {
      amount: PayfyioService.formatAmount(p.amountCents),
      currency: p.currency.toUpperCase(),
      orderId: p.orderId,
    };
    let json: any;
    try {
      json = await this.call('/api/v1/checkout/session-token', 'POST', {
        ...body,
        ...(p.returnUrl ? { returnUrl: p.returnUrl } : {}),
      });
    } catch (err: any) {
      // The return address must be on an origin allowed in the Payfyio project's settings. When
      // it is not, the customer must still be able to pay: the payment settles through the
      // webhook and the billing page reads the invoice, so the return address is only a
      // convenience. Retry without it, and say loudly that the setting needs fixing.
      const rejectedReturnUrl =
        p.returnUrl && err?.status === 400 && /returnUrl/i.test(String(err?.detail ?? ''));
      if (!rejectedReturnUrl) throw err;
      this.logger.error(
        `Payfyio rejected the return URL ${p.returnUrl}; starting the payment without it. Add this origin to the allowed origins of the Payfyio project.`,
      );
      json = await this.call('/api/v1/checkout/session-token', 'POST', body);
    }
    if (!json?.sessionToken) throw new Error('Payfyio returned no session token');
    return { sessionToken: json.sessionToken, expiresAt: json.expiresAt };
  }

  /**
   * Verifies `Payfyio-Signature: t=<unix>,v1=<hex>` = HMAC-SHA256(secret, "<t>.<raw body>")
   * and parses the body. A missing, malformed or wrong signature is `invalid`; a valid one
   * older than five minutes is `stale`.
   */
  verifyWebhook(
    rawBody: Buffer | string,
    header: string | undefined,
    nowMs = Date.now(),
  ): { event: PayfyioWebhookEvent } | { error: 'invalid' } | { error: 'stale'; event: PayfyioWebhookEvent | null } {
    const invalid = { error: 'invalid' as const };
    if (!header || !this.webhookSecret) return invalid;
    let t = '';
    const v1: string[] = [];
    for (const part of header.split(',')) {
      const [k, ...rest] = part.trim().split('=');
      const v = rest.join('=');
      if (k === 't') t = v;
      else if (k === 'v1') v1.push(v);
    }
    if (!/^\d+$/.test(t) || v1.length === 0) return invalid;
    const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const expected = createHmac('sha256', this.webhookSecret).update(`${t}.${body}`).digest();
    const match = v1.some((sig) => {
      if (!/^[0-9a-f]+$/i.test(sig)) return false;
      const got = Buffer.from(sig, 'hex');
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
    if (!match) return invalid;
    let event: PayfyioWebhookEvent | null = null;
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed.id === 'string' && typeof parsed.type === 'string') event = parsed;
    } catch {
      event = null;
    }
    // Checked after the signature, so `stale` is only ever a genuine (late or replayed) event.
    if (Math.abs(nowMs / 1000 - Number(t)) > SIGNATURE_TOLERANCE_SECONDS) return { error: 'stale', event };
    return event ? { event } : invalid;
  }
}
