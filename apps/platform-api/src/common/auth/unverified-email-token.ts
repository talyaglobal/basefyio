/**
 * SEC-1218-7: a project that requires email verification must not accept a user token whose
 * address its holder never confirmed.
 *
 * The project realm's public client allows the password grant, so anyone can sign up with
 * somebody else's address and then ask Keycloak for a token directly, skipping the facade's
 * "email not confirmed" refusal. That token says `email: <victim>` and `email_verified: false`,
 * and row-level policies written against `auth.email()` / `auth.jwt() ->> 'email'` would read it
 * as the victim. Keycloak's realms were not changed in place (no mass migration): the check runs
 * where every user token is accepted, the API-key guard and the facade's own verifier.
 *
 * Such a token is treated as no user token at all, i.e. as the anon key alone. That never grants
 * more than the caller already has (anyone holding the public anon key is `anon`), and it keeps
 * the project's own verification routes usable for the person who just signed up.
 */

/** Anonymous users carry a placeholder address under the reserved `.invalid` TLD: never a mailbox. */
export const ANONYMOUS_EMAIL_SUFFIX = '@anonymous.invalid';

/** `EMAIL_VERIFIED_TOKEN_CHECK=log` admits such tokens and only logs them (opt-out; default enforces). */
export const EMAIL_VERIFIED_TOKEN_CHECK_ENV = 'EMAIL_VERIFIED_TOKEN_CHECK';

export type EmailVerifiedTokenCheckMode = 'enforce' | 'log';

export function emailVerifiedTokenCheckMode(value: unknown): EmailVerifiedTokenCheckMode {
  return String(value ?? '').trim().toLowerCase() === 'log' ? 'log' : 'enforce';
}

/**
 * Whether verified claims name an address that is not confirmed. A token without an address
 * (a provider that sends none) and an anonymous user's placeholder never count: there is no
 * mailbox to impersonate.
 */
export function claimsCarryUnverifiedEmail(claims: Record<string, unknown> | null | undefined): boolean {
  if (!claims) return false;
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email) return false;
  if (email.endsWith(ANONYMOUS_EMAIL_SUFFIX)) return false;
  return !(claims.email_verified === true || claims.email_verified === 'true');
}

/**
 * The native SDK's own-account routes (`/api/rest/v1/auth/...`; the path middleware has already
 * turned `/rest/v1/...` and `/api/p/<id>/...` into that). A project that requires verification
 * still hands the person who just signed up a session there, and the SDK sends it with every
 * call, including verify-email, resend and sign-out. Those routes act on the caller's own account
 * (`sub`), never on rows another address owns, so they keep seeing the token. Anchored at the
 * start: a storage object key or a query string that merely contains the words does not count.
 */
export function isOwnAccountAuthRoute(url: string | undefined | null): boolean {
  const path = String(url ?? '').split('?')[0];
  return /^(\/api)?\/rest\/v1\/auth\/[^/]/.test(path);
}

interface RequireEmailVerifyReader {
  projectAuthConfig: {
    findUnique(args: { where: { projectId: string }; select: { requireEmailVerify: true } }): Promise<{ requireEmailVerify: boolean } | null>;
  };
}

/**
 * A project's `requireEmailVerify`, memoised per process for a short while. Read only for a token
 * that carries an unconfirmed address, so a verified user's request costs nothing extra. No row
 * means the default (true), which is what `ProjectAuthConfigService.getOrCreate` would write.
 * A failed read answers true: such a token is then treated as anon, never as a user.
 */
export class RequireEmailVerifyMemo {
  private readonly entries = new Map<string, { value: boolean; at: number }>();

  constructor(private readonly ttlMs = 30_000, private readonly maxEntries = 10_000) {}

  async get(prisma: RequireEmailVerifyReader, projectId: string): Promise<boolean> {
    const hit = this.entries.get(projectId);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    let value = true;
    try {
      const row = await prisma.projectAuthConfig.findUnique({
        where: { projectId },
        select: { requireEmailVerify: true },
      });
      value = row ? row.requireEmailVerify !== false : true;
    } catch {
      return true;
    }
    if (this.entries.size >= this.maxEntries) this.entries.clear();
    this.entries.set(projectId, { value, at: Date.now() });
    return value;
  }

  forget(projectId?: string): void {
    if (projectId) this.entries.delete(projectId);
    else this.entries.clear();
  }
}

export const requireEmailVerifyMemo = new RequireEmailVerifyMemo();
