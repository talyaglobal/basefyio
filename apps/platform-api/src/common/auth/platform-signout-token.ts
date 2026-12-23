/**
 * The session a dashboard sign-out names (SEC-61, platform sign-out).
 *
 * POST /auth/logout is not behind JwtAuthGuard: a sign-out must work with an expired access token,
 * or with none. The access token it may carry is therefore checked here, the way JwtStrategy
 * checks it (RS256 against the master realm's key set), except that expiry is not required: an
 * expired token still proves which session it belonged to, and recording that session is what
 * makes the sign-out refuse the session's other, still valid access tokens. Only a verified
 * signature names a session; an unverified one is never recorded (a forged `sid` would otherwise
 * end somebody else's session).
 */
import * as jwt from 'jsonwebtoken';
import { JwksClient } from 'jwks-rsa';
import { keycloakJwksFetcher } from './keycloak-resilience';

/** Public key (PEM) for a key id; throws when there is none. */
export type SigningKeyLookup = (kid: string) => Promise<string>;

/** Same key set URL as JwtStrategy, so the last fetched keys (kept by the fetcher per URL) are shared. */
export function platformJwksUri(keycloakUrl: string | undefined): string {
  const base = (keycloakUrl || 'http://localhost:8080').replace(/\/+$/, '');
  return `${base}/realms/master/protocol/openid-connect/certs`;
}

export function jwksSigningKeyLookup(jwksUri: string): SigningKeyLookup {
  const client = new JwksClient({
    jwksUri,
    cache: true,
    rateLimit: true,
    jwksRequestsPerMinute: 10,
    // Bounded by the Keycloak breaker; serves the last fetched keys while Keycloak does not answer.
    fetcher: keycloakJwksFetcher(),
  });
  return async (kid: string) => (await client.getSigningKey(kid)).getPublicKey();
}

/**
 * Claims of a dashboard access token whose signature verifies (expiry not required), or null for
 * anything else: no token, not a JWT, bad signature, unknown key, not an access token, or the key
 * set could not be fetched. Never throws.
 */
export function verifiedSignOutClaims(
  token: string | undefined | null,
  keyFor: SigningKeyLookup,
): Promise<Record<string, unknown> | null> {
  return verifiedClaims(token, keyFor, true);
}

/** The same check with expiry required: the claims of an access token that is valid now, or null. Never throws. */
export function verifiedSessionClaims(
  token: string | undefined | null,
  keyFor: SigningKeyLookup,
): Promise<Record<string, unknown> | null> {
  return verifiedClaims(token, keyFor, false);
}

async function verifiedClaims(
  token: string | undefined | null,
  keyFor: SigningKeyLookup,
  ignoreExpiration: boolean,
): Promise<Record<string, unknown> | null> {
  if (typeof token !== 'string' || token.split('.').length !== 3) return null;
  try {
    const claims = await new Promise<Record<string, unknown>>((resolve, reject) => {
      jwt.verify(
        token,
        (header, cb) => {
          if (!header.kid) return cb(new Error('JWT missing kid'));
          keyFor(header.kid)
            .then((key) => cb(null, key))
            .catch((err) => cb(err));
        },
        { algorithms: ['RS256'], ignoreExpiration },
        (err, decoded) => {
          if (err) return reject(err);
          if (!decoded || typeof decoded !== 'object') return reject(new Error('malformed JWT payload'));
          resolve(decoded as Record<string, unknown>);
        },
      );
    });
    // A refresh or ID token is no bearer credential (Keycloak marks access tokens `Bearer`).
    if (claims.typ !== undefined && claims.typ !== 'Bearer') return null;
    return claims;
  } catch {
    return null;
  }
}
