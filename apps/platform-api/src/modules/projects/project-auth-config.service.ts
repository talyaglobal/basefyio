import { encryptField } from '../../common/crypto/field-crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertPasswordMinLength } from './project-auth-limits';

const CAPTCHA_PROVIDER_NAMES = ['turnstile', 'hcaptcha'];
const MASK = '••••••••';

/** Fields the read endpoint computes; they are not columns and can never be written. */
const READ_ONLY_FIELDS = ['captchaSecretKeySet'];

/**
 * Columns of the auth config a client may write: every scalar column of the model except its keys
 * and timestamps. The route takes a free-form body, and `data` goes straight into Prisma, so an
 * unchecked key is a write operator: {"project":{"update":{"keycloakRealm":"master"}}} is a nested
 * update of the Project row and pointed a project at another realm (SEC-1218-6). Only these names,
 * and only plain values (string, number, boolean, null, or a list of strings), get through.
 */
const NOT_WRITABLE = new Set(['id', 'projectId', 'createdAt', 'updatedAt']);
const WRITABLE_FIELDS = new Set(
  (Object.values(Prisma.ProjectAuthConfigScalarFieldEnum) as string[]).filter((f) => !NOT_WRITABLE.has(f)),
);

export function assertWritableAuthConfig(data: Record<string, any>): void {
  for (const [k, v] of Object.entries(data ?? {})) {
    if (!WRITABLE_FIELDS.has(k)) {
      throw new BadRequestException(coded('AUTH_SETTING_UNKNOWN', `Unknown or read-only auth setting "${k.slice(0, 60)}"`, { setting: k.slice(0, 60) }));
    }
    const plain =
      v === null ||
      ['string', 'number', 'boolean'].includes(typeof v) ||
      (Array.isArray(v) && v.every((x) => typeof x === 'string'));
    if (!plain) {
      throw new BadRequestException(coded('AUTH_SETTING_NOT_PLAIN', `Auth setting "${k}" must be a plain value`, { setting: k }));
    }
  }
}

/**
 * A client may send back what it read: computed fields are dropped (they made Prisma fail with a
 * 500), and a masked secret means "unchanged", so it must never overwrite the stored value. An
 * undefined value means "not sent" (Prisma would skip it too), so it is dropped before the writable
 * check (SEC-1218-39); any other value still has to pass that check.
 */
export function stripReadOnlyAndMasked(data: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (v === undefined || READ_ONLY_FIELDS.includes(k) || v === MASK) continue;
    out[k] = v;
  }
  return out;
}
import { PrismaService } from '../../prisma/prisma.service';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { coded } from '../../common/errors/coded';

const TEMPLATE_FIELDS = [
  'verifyEmailSubject', 'verifyEmailBody',
  'resetPasswordSubject', 'resetPasswordBody',
  'welcomeSubject', 'welcomeBody',
  'inviteUserSubject', 'inviteUserBody',
  'magicLinkSubject', 'magicLinkBody',
  'changeEmailSubject', 'changeEmailBody',
  'reauthSubject', 'reauthBody',
] as const;

/** Access token lifetime bounds in seconds (5 minutes to 30 days). */
const TOKEN_EXPIRY_MIN = 300;
/** Keycloak keeps lifetimes in 32-bit seconds. */
const TOKEN_EXPIRY_MAX = 2_000_000_000;

const DEFAULT_CONFIG = {
  allowSignup: true,
  requireEmailVerify: true,
  minPasswordLength: 6,
  tokenExpirySeconds: 1800,
  smtpHost: null,
  smtpPort: null,
  smtpUser: null,
  smtpPass: null,
  senderEmail: null,
  senderName: null,
};

/**
 * Written when a project is created: a stricter minimum for new projects only (#319).
 * DEFAULT_CONFIG stays as it was, because older projects get their row from it on first read.
 */
export const NEW_PROJECT_AUTH_CONFIG = { ...DEFAULT_CONFIG, minPasswordLength: 8 };

@Injectable()
export class ProjectAuthConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
  ) {}

  async getOrCreate(projectId: string) {
    const existing = await this.prisma.projectAuthConfig.findUnique({
      where: { projectId },
    });
    if (existing) return this.sanitize(existing);

    const created = await this.prisma.projectAuthConfig.create({
      data: { projectId, ...DEFAULT_CONFIG },
    });
    return this.sanitize(created);
  }

  async update(
    projectId: string,
    data: Record<string, any>,
    userId?: string,
  ) {
    await this.getOrCreate(projectId);
    data = stripReadOnlyAndMasked(data);
    assertWritableAuthConfig(data);

    if (data.minPasswordLength !== undefined) {
      data = { ...data, minPasswordLength: assertPasswordMinLength(data.minPasswordLength) };
    }

    if (data.redirectUrls !== undefined) {
      data = { ...data, redirectUrls: assertRedirectUrls(data.redirectUrls) };
    }

    if (data.tokenExpirySeconds !== undefined) {
      // null, '' or 0: users stay signed in until they sign out (stored as 0).
      const raw = data.tokenExpirySeconds;
      const n = raw === null || raw === '' ? 0 : Number(raw);
      if (!Number.isInteger(n) || (n !== 0 && (n < TOKEN_EXPIRY_MIN || n > TOKEN_EXPIRY_MAX))) {
        throw new BadRequestException(
          coded('AUTH_TOKEN_EXPIRY_INVALID', `tokenExpirySeconds must be empty or 0 (signed in until sign-out), or a whole number from ${TOKEN_EXPIRY_MIN}`, { min: TOKEN_EXPIRY_MIN }),
        );
      }
      data = { ...data, tokenExpirySeconds: n };
    }

    if (data.emailProvider === 'smtp') {
      const cur: Record<string, any> = await this.getRaw(projectId);
      const has = (k: string) => (k in data ? data[k] : cur[k]);
      if (!String(has('smtpHost') ?? '').trim() || !String(has('smtpUser') ?? '').trim() || !has('smtpPass')) {
        throw new BadRequestException(coded('AUTH_SMTP_INCOMPLETE', 'Custom SMTP needs a host, username and password'));
      }
    } else if (data.emailProvider === 'tsmartsend') {
      const cur: Record<string, any> = await this.getRaw(projectId);
      const sender = 'senderEmail' in data ? data.senderEmail : cur.senderEmail;
      if (!String(sender ?? '').trim()) {
        // tsmartsend refuses mail from a domain that is not verified in the project, so the platform's
        // fallback sender (noreply@basefyio.com) can never work: the project must name its own address.
        throw new BadRequestException(coded('AUTH_TSMARTSEND_SENDER_REQUIRED', 'tsmartsend needs a sender address on a domain verified in your tsmartsend project'));
      }
      const incoming = typeof data.tsmartsendApiKey === 'string' ? data.tsmartsendApiKey.trim() : '';
      if (incoming) {
        if (!/^ts_[A-Za-z0-9_-]{8,}$/.test(incoming)) {
          throw new BadRequestException(coded('AUTH_TSMARTSEND_KEY_INVALID', 'A tsmartsend API key starts with "ts_"'));
        }
        data = { ...data, tsmartsendApiKey: encryptField(incoming) };
      } else if (!cur.tsmartsendApiKey) {
        throw new BadRequestException(coded('AUTH_TSMARTSEND_KEY_REQUIRED', 'tsmartsend needs an API key (it starts with "ts_")'));
      } else {
        const { tsmartsendApiKey: _unchanged, ...rest } = data;
        data = rest;
      }
    } else if (data.emailProvider === 'none') {
      // The project's app sends every auth mail; stored credentials are dropped so nothing falls back to them.
      data = { ...data, smtpHost: null, smtpUser: null, smtpPass: null, tsmartsendApiKey: null };
    } else if (data.emailProvider === null || data.emailProvider === '') {
      // Back to the platform default: drop the SMTP settings so they are not used as a fallback.
      data = { ...data, emailProvider: null, smtpHost: null, smtpUser: null, smtpPass: null, tsmartsendApiKey: null };
    }

    if (['captchaEnabled', 'captchaProvider', 'captchaSiteKey', 'captchaSecretKey'].some((k) => k in data)) {
      data = await this.withCaptcha(projectId, data);
    }

    if ('passkeyEnabled' in data && typeof data.passkeyEnabled !== 'boolean') {
      throw new BadRequestException('passkeyEnabled must be a boolean');
    }

    const updated = await this.prisma.projectAuthConfig.update({
      where: { projectId },
      data,
    });

    const keys = Object.keys(data).filter((k) => !k.endsWith('Pass') && !k.endsWith('Secret') && !k.endsWith('ApiKey'));
    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.AUTH_CONFIG_UPDATED,
      title:
        'passkeyEnabled' in data
          ? `Passkeys turned ${data.passkeyEnabled ? 'on' : 'off'}${keys.length > 1 ? ' (with other auth settings)' : ''}`
          : 'Auth / email configuration updated',
      detail: keys.length ? `Fields: ${keys.slice(0, 20).join(', ')}` : undefined,
      metadata: { keys },
    });

    return this.sanitize(updated);
  }

  /**
   * Validates the CAPTCHA fields. The secret is write-only: a new value is encrypted, an empty
   * value (or the mask) keeps the stored one, null removes it and turns the check off.
   */
  private async withCaptcha(projectId: string, input: Record<string, any>) {
    const data = { ...input };
    if ('captchaEnabled' in data && typeof data.captchaEnabled !== 'boolean') {
      throw new BadRequestException('captchaEnabled must be a boolean');
    }
    if ('captchaProvider' in data) {
      const v = data.captchaProvider;
      if (v === '' || v === null) data.captchaProvider = null;
      else if (typeof v !== 'string' || !CAPTCHA_PROVIDER_NAMES.includes(v)) {
        throw new BadRequestException('captchaProvider must be "turnstile" or "hcaptcha"');
      }
    }
    if ('captchaSiteKey' in data) {
      const v = data.captchaSiteKey;
      if (v !== null && typeof v !== 'string') throw new BadRequestException('captchaSiteKey must be a string');
      data.captchaSiteKey = typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;
    }
    if ('captchaSecretKey' in data) {
      const v = data.captchaSecretKey;
      if (v === null) {
        data.captchaSecretKey = null;
        data.captchaEnabled = false;
      } else if (typeof v !== 'string') {
        throw new BadRequestException('captchaSecretKey must be a string');
      } else if (!v.trim() || v === MASK) {
        delete data.captchaSecretKey;
      } else {
        data.captchaSecretKey = encryptField(v.trim().slice(0, 500));
      }
    }
    const cur: Record<string, any> = await this.getRaw(projectId);
    const pick = (k: string) => (k in data ? data[k] : cur[k]);
    if (pick('captchaEnabled') === true && (!pick('captchaProvider') || !pick('captchaSecretKey'))) {
      throw new BadRequestException(coded('AUTH_CAPTCHA_INCOMPLETE', 'Turning on CAPTCHA needs a provider and its secret key'));
    }
    if (data.captchaProvider === null && 'captchaProvider' in input) data.captchaEnabled = false;
    return data;
  }

  async getRaw(projectId: string) {
    const existing = await this.prisma.projectAuthConfig.findUnique({
      where: { projectId },
    });
    if (existing) return existing;

    return this.prisma.projectAuthConfig.create({
      data: { projectId, ...DEFAULT_CONFIG },
    });
  }

  private sanitize(config: any) {
    const result: Record<string, any> = {
      allowSignup: config.allowSignup,
      requireEmailVerify: config.requireEmailVerify,
      minPasswordLength: config.minPasswordLength,
      tokenExpirySeconds: config.tokenExpirySeconds,
      emailProvider: config.emailProvider ?? null,
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpUser: config.smtpUser,
      smtpPass: config.smtpPass ? '••••••••' : null,
      senderEmail: config.senderEmail,
      senderName: config.senderName,
      resendApiKey: config.resendApiKey ? '••••••••' : null,
      tsmartsendApiKey: config.tsmartsendApiKey ? '••••••••' : null,
      sendgridApiKey: config.sendgridApiKey ? '••••••••' : null,
      sesAccessKey: config.sesAccessKey ? '••••••••' : null,
      sesSecretKey: config.sesSecretKey ? '••••••••' : null,
      sesRegion: config.sesRegion ?? null,
    };

    for (const field of TEMPLATE_FIELDS) {
      result[field] = config[field] ?? null;
    }

    result.redirectUrls = Array.isArray(config.redirectUrls) ? config.redirectUrls : [];
    result.googleEnabled = config.googleEnabled ?? false;
    result.googleClientId = config.googleClientId ?? null;
    result.googleClientSecret = config.googleClientSecret ? '••••••••' : null;
    result.githubEnabled = config.githubEnabled ?? false;
    result.githubClientId = config.githubClientId ?? null;
    result.githubClientSecret = config.githubClientSecret ? '••••••••' : null;
    result.microsoftEnabled = config.microsoftEnabled ?? false;
    result.microsoftClientId = config.microsoftClientId ?? null;
    result.microsoftClientSecret = config.microsoftClientSecret ? '••••••••' : null;
    result.appleEnabled = config.appleEnabled ?? false;
    result.appleClientId = config.appleClientId ?? null;
    result.appleClientSecret = config.appleClientSecret ? '••••••••' : null;
    result.gitlabEnabled = config.gitlabEnabled ?? false;
    result.gitlabClientId = config.gitlabClientId ?? null;
    result.gitlabClientSecret = config.gitlabClientSecret ? '••••••••' : null;
    result.linkedinEnabled = config.linkedinEnabled ?? false;
    result.linkedinClientId = config.linkedinClientId ?? null;
    result.linkedinClientSecret = config.linkedinClientSecret ? '••••••••' : null;
    result.facebookEnabled = config.facebookEnabled ?? false;
    result.facebookClientId = config.facebookClientId ?? null;
    result.facebookClientSecret = config.facebookClientSecret ? '••••••••' : null;
    result.twitterEnabled = config.twitterEnabled ?? false;
    result.twitterClientId = config.twitterClientId ?? null;
    result.twitterClientSecret = config.twitterClientSecret ? '••••••••' : null;
    result.allowAnonymous = config.allowAnonymous ?? false;
    result.mfaEnforceEnrollment = config.mfaEnforceEnrollment ?? false;
    result.captchaEnabled = config.captchaEnabled ?? false;
    result.captchaProvider = config.captchaProvider ?? null;
    result.captchaSiteKey = config.captchaSiteKey ?? null;
    // The secret itself never leaves the server, not even masked.
    result.captchaSecretKeySet = !!config.captchaSecretKey;
    result.passkeyEnabled = config.passkeyEnabled ?? false;

    return result;
  }
}

/**
 * Redirect URLs receive the tokens in the URL fragment, so a plain-http address
 * would send them over the wire unencrypted: only https, or http on a loopback
 * host for local development.
 */
export function assertRedirectUrls(value: unknown): string[] {
  if (!Array.isArray(value)) throw new BadRequestException('redirectUrls must be a list of URLs');
  return value.map((entry) => {
    const raw = typeof entry === 'string' ? entry.trim() : '';
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new BadRequestException(coded('AUTH_REDIRECT_URL_INVALID', `Redirect URL "${raw}" is not a full http(s) URL`, { url: raw }));
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new BadRequestException(
        coded('AUTH_REDIRECT_URL_NOT_HTTPS', `Redirect URL "${raw}" must use https (http is only allowed for localhost)`, { url: raw }),
      );
    }
    return raw;
  });
}
