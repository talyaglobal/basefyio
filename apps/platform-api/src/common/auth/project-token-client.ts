/**
 * SEC-1218-22: which of a project realm's clients a user token may come from, and when its
 * `aal2` claim counts.
 *
 * Every project realm has two public clients the API hands sessions out through: `<realm>-anon`
 * (aal1) and `<realm>-anon-aal2` (a session that passed the second factor; the client's mappers
 * stamp `aal: aal2` and `amr: totp` on every token it issues). Keycloak also gives each realm
 * clients of its own (`admin-cli`, `account-console`, `security-admin-console`, …), public and,
 * for `admin-cli`, open to the password grant. A token of any of those is signed by the same
 * realm key with the same issuer, so a guard that checks signature and `iss` alone admits it.
 *
 * Two rules, applied where a user token is accepted (the API-key guard and ProjectJwtVerifier):
 *
 *  1. `azp` must be one of the two public clients. Keycloak always writes `azp` into an access
 *     token, so a token without one is not one of ours either.
 *     `PROJECT_TOKEN_AZP_CHECK=log` admits other clients and only logs them (opt-out).
 *
 *  2. A `<realm>-anon-aal2` token is honoured as aal2 only when it was minted by the API:
 *     minting impersonates the user (admin API) and exchanges a code, so the Keycloak user
 *     session carries the `IMPERSONATOR_ID` note, which the client's `bf_mint` mapper copies
 *     into every token of that session, refreshes included. A token of that client without the
 *     claim came from a password grant or an interactive sign-in on the client — a password,
 *     no second factor — and is read as aal1 (`aal` rewritten, `amr` dropped). The user is still
 *     who the password says; only the second factor is not believed.
 *     `AAL2_CLIENT_HARDENING=log` keeps such tokens at aal2 and logs them; `off` also leaves the
 *     realm's client as it was (no mapper, direct grant untouched). Default `on`.
 */

/** The claim the aal2 client's session-note mapper writes for an API-minted session. */
export const AAL2_MINT_CLAIM = 'bf_mint';

/** Keycloak's note on a user session that began with an admin impersonation. */
export const IMPERSONATOR_SESSION_NOTE = 'IMPERSONATOR_ID';

export const PROJECT_TOKEN_AZP_CHECK_ENV = 'PROJECT_TOKEN_AZP_CHECK';
export const AAL2_CLIENT_HARDENING_ENV = 'AAL2_CLIENT_HARDENING';

export type AzpCheckMode = 'enforce' | 'log';
export type Aal2HardeningMode = 'on' | 'log' | 'off';

export function azpCheckMode(value: unknown): AzpCheckMode {
  return String(value ?? '').trim().toLowerCase() === 'log' ? 'log' : 'enforce';
}

export function aal2HardeningMode(value: unknown): Aal2HardeningMode {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'off' || v === 'false' || v === '0') return 'off';
  if (v === 'log') return 'log';
  return 'on';
}

/** The clients whose tokens count as a user of the realm. */
export function projectTokenClients(realm: string): string[] {
  return [`${realm}-anon`, `${realm}-anon-aal2`];
}

/** Whether `azp` names one of the realm's two public clients (a missing `azp` does not). */
export function isProjectTokenClient(realm: string, azp: unknown): boolean {
  return typeof azp === 'string' && projectTokenClients(realm).includes(azp);
}

/** Whether a verified token claims aal2 without having been minted by the API (rule 2). */
export function isUnmintedAal2(realm: string, claims: Record<string, unknown>): boolean {
  if (claims.azp !== `${realm}-anon-aal2`) return false;
  const marker = claims[AAL2_MINT_CLAIM];
  return !(typeof marker === 'string' && marker.length > 0);
}

/** The claims of an unminted aal2 token as what it proves: a password, aal1. */
export function demoteToAal1(claims: Record<string, unknown>): Record<string, unknown> {
  const { amr: _amr, ...rest } = claims;
  return { ...rest, aal: 'aal1' };
}

export type ScreenedToken =
  | { verdict: 'accept'; claims: Record<string, unknown> }
  | { verdict: 'reject'; reason: string };

/**
 * Apply both rules to claims whose signature, issuer and expiry have already been verified.
 * `note` is told about everything a stricter mode would have changed (for a rate-limited log).
 */
export function screenProjectToken(
  realm: string,
  claims: Record<string, unknown>,
  modes: { azp: AzpCheckMode; aal2: Aal2HardeningMode },
  note: (what: 'foreign-client' | 'unminted-aal2', detail: string) => void = () => undefined,
): ScreenedToken {
  if (!isProjectTokenClient(realm, claims.azp)) {
    const detail = `issued to ${typeof claims.azp === 'string' ? claims.azp : 'no client'}`;
    note('foreign-client', detail);
    if (modes.azp === 'enforce') return { verdict: 'reject', reason: detail };
  }
  if (modes.aal2 !== 'off' && isUnmintedAal2(realm, claims)) {
    note('unminted-aal2', `aal2 token of ${String(claims.azp)} without ${AAL2_MINT_CLAIM}`);
    if (modes.aal2 === 'on') return { verdict: 'accept', claims: demoteToAal1(claims) };
  }
  return { verdict: 'accept', claims };
}

/**
 * The mapper that marks an API-minted session on `<realm>-anon-aal2`: the user session note
 * Keycloak sets on impersonation, into access tokens only (not the ID token or userinfo).
 */
export const AAL2_MINT_MAPPER = {
  name: AAL2_MINT_CLAIM,
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usersessionmodel-note-mapper',
  config: {
    'user.session.note': IMPERSONATOR_SESSION_NOTE,
    'claim.name': AAL2_MINT_CLAIM,
    'jsonType.label': 'String',
    'id.token.claim': 'false',
    'access.token.claim': 'true',
    'userinfo.token.claim': 'false',
    'introspection.token.claim': 'true',
  },
};
