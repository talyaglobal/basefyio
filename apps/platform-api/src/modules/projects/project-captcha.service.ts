import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { decryptField } from '../../common/crypto/field-crypto';
import { ProjectAuthConfigService } from './project-auth-config.service';

export const CAPTCHA_PROVIDERS = ['turnstile', 'hcaptcha'] as const;
export type CaptchaProvider = (typeof CAPTCHA_PROVIDERS)[number];

export const SITEVERIFY_URL: Record<CaptchaProvider, string> = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  hcaptcha: 'https://api.hcaptcha.com/siteverify',
};

/** Provider tokens are at most ~2 KB; anything far longer is not a token. */
const MAX_TOKEN_LENGTH = 4096;
const VERIFY_TIMEOUT_MS = 5000;

/** The refusal every protected route answers with; `code` lets the GoTrue facade name it. */
export class CaptchaError extends BadRequestException {
  constructor(message: string) {
    super({ statusCode: 400, message, code: 'captcha_failed' });
  }
}

/**
 * Per-project CAPTCHA for the project's own end users (sign-up, sign-in, anonymous sign-in,
 * magic link, password reset, verification resend). Off until the project owner turns it on
 * with their own provider secret; while off it reads the setting and returns, with no network call.
 */
@Injectable()
export class ProjectCaptchaService {
  private readonly logger = new Logger(ProjectCaptchaService.name);

  constructor(private readonly authConfig: ProjectAuthConfigService) {}

  async assertHuman(projectId: string, token: unknown, remoteIp?: string): Promise<void> {
    const cfg: Record<string, any> = await this.authConfig.getRaw(projectId);
    if (!cfg?.captchaEnabled) return;

    if (typeof token !== 'string' || !token.trim()) {
      throw new CaptchaError('captchaToken is required: this project protects sign-in with a CAPTCHA');
    }
    if (token.length > MAX_TOKEN_LENGTH) {
      throw new CaptchaError('CAPTCHA verification failed. Solve the challenge again and retry.');
    }

    const provider = cfg.captchaProvider as CaptchaProvider;
    const secret = cfg.captchaSecretKey ? decryptField(cfg.captchaSecretKey) : null;
    if (!CAPTCHA_PROVIDERS.includes(provider) || !secret) {
      // Saving the config refuses this state; if it happens anyway, refuse rather than skip the check.
      this.logger.error(`Project ${projectId} has CAPTCHA enabled without a provider or secret`);
      throw new CaptchaError('CAPTCHA verification is not configured correctly for this project.');
    }

    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    if (provider === 'hcaptcha' && cfg.captchaSiteKey) body.set('sitekey', cfg.captchaSiteKey);

    let success = false;
    try {
      const res = await fetch(SITEVERIFY_URL[provider], {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      const json = (await res.json()) as { success?: boolean };
      success = json?.success === true;
    } catch (err) {
      // Fail closed: the owner turned this on to stop bots, so a token we cannot verify is refused
      // (the platform's own sign-up Turnstile fails open; that is our choice, this one is theirs).
      this.logger.warn(`CAPTCHA (${provider}) unreachable for project ${projectId}: ${(err as Error).message}`);
      throw new CaptchaError('CAPTCHA verification is unavailable right now. Please try again in a moment.');
    }
    if (!success) {
      throw new CaptchaError('CAPTCHA verification failed. Solve the challenge again and retry.');
    }
  }
}
