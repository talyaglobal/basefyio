import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { EmailService } from '../email/email.service';
import { RedisService } from '../redis/redis.service';
import { COUNT_HIT } from '../../common/guards/rate-limit.guard';
import { TurnstileService } from '../auth/turnstile.service';
import { ENTERPRISE_ADDRESS_LIMIT, ENTERPRISE_IP_LIMIT, INQUIRY_NOT_DELIVERED_MESSAGE } from './enterprise.constants';
import { InquiryInput, newInquiryReference, RawInquiry, validateInquiry } from './enterprise-fields';

export interface EnterpriseSettings {
  notifyEmails: string;
}

export interface InquiryRequest {
  body: Record<string, unknown>;
  ip?: string | null;
}

export interface InquiryResult {
  reference: string;
  receivedAt: string;
}

function tooMany(retryAfterSeconds: number, message: string): HttpException {
  return new HttpException(
    { statusCode: 429, code: 'rate_limited', message, details: { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/**
 * Public Enterprise inquiry intake (website /enterprise form). Nothing is stored: the answers
 * go to the sales inbox by mail and the requester gets a copy with the reference only. The
 * order is part of the contract: honeypot → per-address-of-origin limit → human check →
 * fields → per-e-mail cap → sales mail (must reach at least one recipient) → requester copy.
 * Logs carry the reference only, never the answers or the address.
 */
@Injectable()
export class EnterpriseInquiriesService {
  private readonly logger = new Logger(EnterpriseInquiriesService.name);

  constructor(
    private readonly email: EmailService,
    private readonly redis: RedisService,
    private readonly turnstile: TurnstileService,
    private readonly config: ConfigService,
  ) {}

  settings(): EnterpriseSettings {
    const c = this.config.get<Partial<EnterpriseSettings>>('enterprise') ?? {};
    return { notifyEmails: c.notifyEmails || 'support@talyasmart.com' };
  }

  async submit(input: InquiryRequest): Promise<InquiryResult> {
    const ip = input.ip || 'unknown';
    const body = input.body ?? {};

    // 1. Honeypot: a normal-looking answer, nothing sent. The hit still counts against the address.
    const fax = body.fax;
    if (typeof fax === 'string' ? fax.trim() !== '' : fax != null && fax !== '') {
      await this.hit(`rl:enterprise:inquiry:${ip}`, ENTERPRISE_IP_LIMIT.windowSeconds);
      this.logger.warn('Enterprise inquiry dropped: honeypot field filled');
      return { reference: newInquiryReference(), receivedAt: new Date().toISOString() };
    }

    // 2. Per client address.
    const ipHit = await this.hit(`rl:enterprise:inquiry:${ip}`, ENTERPRISE_IP_LIMIT.windowSeconds);
    if (ipHit && ipHit.count > ENTERPRISE_IP_LIMIT.max) {
      throw tooMany(ipHit.ttl, 'Too many requests from this network. Please try again later.');
    }

    // 3. Human check (a no-op while the Turnstile keys are not set).
    const token = typeof body.turnstileToken === 'string' ? body.turnstileToken : undefined;
    await this.turnstile.assertHuman(token, input.ip ?? undefined, 'enterprise');

    // 4. Fields.
    const { value, errors } = validateInquiry(body as RawInquiry);
    if (Object.keys(errors).length) {
      throw new BadRequestException({ message: 'Some answers need attention.', code: 'validation_failed', details: errors });
    }

    // 5. Per e-mail address per day.
    const addrHit = await this.hit(`enterprise:inquiry:addr:${sha256(value.email)}`, ENTERPRISE_ADDRESS_LIMIT.windowSeconds);
    if (addrHit && addrHit.count > ENTERPRISE_ADDRESS_LIMIT.max) {
      throw tooMany(addrHit.ttl, 'Too many requests from this e-mail address today. Please try again later.');
    }

    // 6. The sales mail: the request only counts once at least one recipient got it.
    const reference = newInquiryReference();
    const now = new Date();
    const delivered = await this.notifySales(reference, now, value);
    if (!delivered) {
      this.logger.error(`Enterprise inquiry ${reference} could not be delivered to any recipient`);
      throw new HttpException(
        { statusCode: 502, code: 'inquiry_not_delivered', message: INQUIRY_NOT_DELIVERED_MESSAGE },
        HttpStatus.BAD_GATEWAY,
      );
    }

    // 7. The requester's copy: a failure here does not fail the request (sales already has it).
    try {
      const sent = await this.email.sendEnterpriseInquiryReceived(value.email, { reference }, { locale: value.locale });
      if (!sent) this.logger.warn(`Enterprise inquiry ${reference}: confirmation mail was not sent`);
    } catch (e) {
      this.logger.warn(`Enterprise inquiry ${reference}: confirmation mail failed: ${(e as Error)?.message ?? e}`);
    }

    this.logger.log(`Enterprise inquiry ${reference} received`);
    return { reference, receivedAt: now.toISOString() };
  }

  /** True when at least one recipient's mail was accepted (send() resolves null on failure). */
  private async notifySales(reference: string, now: Date, value: InquiryInput): Promise<boolean> {
    const recipients = this.settings()
      .notifyEmails.split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const receivedAt = now.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
    const results = await Promise.all(
      recipients.map(async (to) => {
        try {
          return !!(await this.email.sendEnterpriseInquiryNotification(to, { reference, receivedAt, ...value }));
        } catch (e) {
          this.logger.warn(`Enterprise inquiry ${reference}: notification mail failed: ${(e as Error)?.message ?? e}`);
          return false;
        }
      }),
    );
    return results.some(Boolean);
  }

  /** Count a hit in a window; null when Redis is unavailable (the form stays usable). */
  private async hit(key: string, windowSeconds: number): Promise<{ count: number; ttl: number } | null> {
    try {
      const client = this.redis.getClient();
      const count = Number(await client.eval(COUNT_HIT, 1, key, String(windowSeconds)));
      const ttl = count > 1 ? Number(await client.ttl(key)) : windowSeconds;
      return { count, ttl: ttl > 0 ? ttl : windowSeconds };
    } catch {
      return null;
    }
  }
}
