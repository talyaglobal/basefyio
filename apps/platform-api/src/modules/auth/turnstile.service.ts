import { BadRequestException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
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
export type TurnstileAction = 'sign-up' | 'sign-in' | 'careers' | 'enterprise';

/**
 * The `action` the widget is rendered with, checked against siteverify's answer
 * so a token from one form is not accepted on another. Sign-up renders no
 * action and is not checked (unchanged); the sign-in widget renders `login`, the careers
 * application form `careers`, the Enterprise inquiry form `enterprise`.
 */
const EXPECTED_WIDGET_ACTION: Record<TurnstileAction, string | null> = {
  'sign-up': null,
  'sign-in': 'login',
  careers: 'careers',
  enterprise: 'enterprise',
};

/** Fail-opens (Cloudflare unreachable) within this window that raise a console alert. */
const FAIL_OPEN_ALERT_COUNT = 3;
const FAIL_OPEN_WINDOW_MS = 10 * 60 * 1000;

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
  careers: {
    button: 'Submit application',
    unavailable:
      'The human check is briefly unavailable on our side. Your answers are kept on this page; please try again in a few minutes.',
    refused: 'job application',
    logConfig: 'Every job application is refused until it is fixed.',
  },
  enterprise: {
    button: 'Request an assessment',
    unavailable:
      'The human check is briefly unavailable on our side. Your answers are kept on this page; please try again in a few minutes.',
    refused: 'enterprise inquiry',
    logConfig: 'Every enterprise inquiry is refused until it is fixed.',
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
  /** When this pod last let a request through because Cloudflare could not be reached. */
  private failOpens: number[] = [];

  // Optional: specs build the service bare. The alerts service is looked up lazily
  // (PlatformAlertsModule imports AuthModule, so it cannot be injected here directly).
  constructor(@Optional() private readonly moduleRef?: ModuleRef) {}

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
    let json: { success?: boolean; action?: string; 'error-codes'?: string[] };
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
      this.recordFailOpen(action, (err as Error).message);
      return;
    }
    const expectedAction = EXPECTED_WIDGET_ACTION[action];
    if (json?.success === true && expectedAction && json.action !== expectedAction) {
      // A real token, but from another form (e.g. the sign-up widget): not accepted here.
      this.logger.warn(`Turnstile token for action "${json.action ?? ''}" refused on ${w.refused}`);
      throw new BadRequestException({
        message: `The human check failed. Please complete it again and press ${w.button}.`,
        code: 'captcha_failed',
      });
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

  /**
   * Fail-open is accepted (a Cloudflare outage must not stop sign-up or sign-in),
   * but repeated fail-opens mean the check is not running: tell the operator in
   * the console alert feed (deduplicated there to one open alert per hour).
   */
  private recordFailOpen(action: TurnstileAction, reason: string): void {
    const now = Date.now();
    this.failOpens = this.failOpens.filter((t) => now - t < FAIL_OPEN_WINDOW_MS);
    this.failOpens.push(now);
    if (this.failOpens.length < FAIL_OPEN_ALERT_COUNT) return;
    let alerts: PlatformAlertsService | undefined;
    try {
      alerts = this.moduleRef?.get(PlatformAlertsService, { strict: false });
    } catch {
      alerts = undefined;
    }
    if (!alerts) return;
    // Not awaited: recording the alert must never slow down the request it describes.
    void alerts
      .raise({
        kind: 'turnstile_fail_open',
        severity: 'warning',
        title: 'Human check is being skipped: Cloudflare Turnstile cannot be reached',
        detail:
          `${this.failOpens.length} ${action} requests in the last 10 minutes were let through without ` +
          `Turnstile verification (last error: ${reason}). The per-IP rate limit and the sign-in lock still apply.`,
        metadata: { action, count: this.failOpens.length, reason },
      })
      .catch(() => undefined);
  }
}
