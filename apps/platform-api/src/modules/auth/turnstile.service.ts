import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { isIP } from 'net';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Siteverify error codes that mean our own configuration is wrong, not the visitor. */
const CONFIG_ERROR_CODES = new Set(['missing-input-secret', 'invalid-input-secret', 'bad-request']);

/**
 * True for an address Cloudflare can never have seen the visitor at: loopback,
 * RFC 1918, CGNAT (100.64/10), link-local, unique-local IPv6. Behind the
 * cluster's load balancer `req.ip` is the balancer/node address (#344), and
 * siteverify refuses a valid token when `remoteip` names a different client.
 */
export function isNonPublicIp(ip: string | undefined | null): boolean {
  if (!ip) return true;
  let a = ip.trim();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  const kind = isIP(a);
  if (kind === 0) return true;
  if (kind === 4) {
    const [p, q] = a.split('.').map((n) => Number(n));
    return (
      p === 10 ||
      p === 127 ||
      p === 0 ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 169 && q === 254) ||
      (p === 100 && q >= 64 && q <= 127)
    );
  }
  const l = a.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
}

/** Which form the check guards; it only changes the wording of the error messages. */
export type TurnstileAction = 'sign-up' | 'sign-in';

const WORDING: Record<TurnstileAction, { button: string; unavailable: string; refused: string; logConfig: string }> = {
  'sign-up': {
    button: 'Sign up',
    unavailable:
      'Email sign-up is briefly unavailable on our side. Please try again in a few minutes, or sign up with Google or GitHub.',
    refused: 'sign-up',
    logConfig: 'Every email sign-up is refused until it is fixed.',
  },
  'sign-in': {
    button: 'Sign in',
    unavailable:
      'The human check is briefly unavailable on our side. Please try again in a few minutes, reset your password, or sign in with Google or GitHub.',
    refused: 'sign-in',
    logConfig: 'Password sign-in after repeated failures is refused until it is fixed.',
  },
};

/**
 * Cloudflare Turnstile check for sign-up, and for sign-in once an account has
 * repeated failed attempts (#419). It is off until both TURNSTILE_SITE_KEY and
 * TURNSTILE_SECRET_KEY are set. If Cloudflare itself cannot be reached the request is let
 * through (fail open): a Cloudflare outage must not stop customers from signing up, and the
 * per-IP rate limit still applies. A token Cloudflare refuses is always refused.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  get siteKey(): string | null {
    const key = process.env.TURNSTILE_SITE_KEY?.trim();
    return key && this.secret ? key : null;
  }

  private get secret(): string | null {
    return process.env.TURNSTILE_SECRET_KEY?.trim() || null;
  }

  get enabled(): boolean {
    return this.siteKey !== null;
  }

  async assertHuman(token: string | undefined, ip?: string, action: TurnstileAction = 'sign-up'): Promise<void> {
    if (!this.enabled) return;
    const w = WORDING[action];
    const response = typeof token === 'string' ? token.trim() : '';
    if (!response) {
      throw new BadRequestException({
        message: 'Please complete the human check and try again.',
        code: 'captcha_required',
      });
    }
    let json: { success?: boolean; 'error-codes'?: string[] };
    try {
      const body = new URLSearchParams({ secret: this.secret as string, response });
      // Only a public address can be the visitor Cloudflare saw. A private one is our own
      // load balancer or pod and would make Cloudflare refuse a good token.
      if (ip && !isNonPublicIp(ip)) body.set('remoteip', ip);
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(5000),
      });
      json = (await res.json()) as typeof json;
    } catch (err) {
      this.logger.warn(`Turnstile verification unavailable, letting the request through: ${(err as Error).message}`);
      return;
    }
    if (json?.success === true) return;

    const codes = Array.isArray(json?.['error-codes']) ? json['error-codes'] : [];
    if (codes.some((c) => CONFIG_ERROR_CODES.has(c))) {
      // Our secret is wrong or missing: no visitor can pass. Say so loudly; never let the
      // request through, and never blame the visitor.
      this.logger.error(
        `Turnstile siteverify rejected our configuration (${codes.join(', ')}): check that TURNSTILE_SECRET_KEY ` +
          `belongs to the same widget as TURNSTILE_SITE_KEY. ${w.logConfig}`,
      );
      throw new ServiceUnavailableException({
        message: w.unavailable,
        code: 'captcha_unavailable',
      });
    }
    this.logger.warn(`Turnstile refused a ${w.refused} token: ${codes.join(', ') || 'no error code'}`);
    if (codes.includes('timeout-or-duplicate')) {
      throw new BadRequestException({
        message: `The human check expired. It has been refreshed; please press ${w.button} again.`,
        code: 'captcha_expired',
      });
    }
    throw new BadRequestException({
      message: `The human check failed. Please complete it again and press ${w.button}.`,
      code: 'captcha_failed',
    });
  }
}
