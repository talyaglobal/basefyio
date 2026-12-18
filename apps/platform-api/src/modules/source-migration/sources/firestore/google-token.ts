import { createPrivateKey, sign } from 'crypto';
import { SourceError } from '../../source';
import type { ServiceAccountCredentials } from './service-account';

/**
 * OAuth access tokens for a service account, by the JWT-bearer grant (RFC 7523), signed here with node:crypto:
 * no Google SDK, no new dependency.
 *
 * The token host is fixed. The key file's own `token_uri` is never read (service-account.ts).
 *
 * Scope: `https://www.googleapis.com/auth/datastore`. Firestore's REST API accepts only this scope and
 * `cloud-platform`; there is no read-only scope it honours (`cloud-platform.read-only` is not in its list), so
 * `datastore` is the least privilege that works: it reaches Firestore/Datastore and nothing else in the project.
 * Read-only is enforced twice more: the client only calls read methods (firestore-client.ts), and the docs ask the
 * user to give the service account the "Cloud Datastore Viewer" role (roles/datastore.viewer), which cannot write.
 */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

/** Tokens live an hour; a new one is fetched this long before the old one ends. */
const REFRESH_MARGIN_S = 300;
const TOKEN_LIFETIME_S = 3600;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** A signed RS256 JWT asking for an access token for `scope`. */
export function signServiceAccountJwt(
  creds: Pick<ServiceAccountCredentials, 'clientEmail' | 'privateKey'>,
  scope: string = FIRESTORE_SCOPE,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: creds.clientEmail,
    scope,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + TOKEN_LIFETIME_S,
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(input), createPrivateKey(creds.privateKey));
  return `${input}.${b64url(signature)}`;
}

export interface AccessToken {
  token: string;
  /** Epoch seconds. */
  expiresAt: number;
}

/**
 * Holds one service account's access token and renews it before it ends. `current()` is the last token handed out,
 * for the redactor; it is never logged.
 */
export class GoogleTokenProvider {
  private cached: AccessToken | null = null;
  private pending: Promise<AccessToken> | null = null;

  constructor(
    private readonly creds: ServiceAccountCredentials,
    private readonly fetchFn: typeof fetch,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  current(): string | null {
    return this.cached?.token ?? null;
  }

  /** Forget the token (the API answered 401): the next `get()` asks for a new one. */
  invalidate(): void {
    this.cached = null;
  }

  async get(): Promise<string> {
    if (this.cached && this.cached.expiresAt - REFRESH_MARGIN_S > this.now()) return this.cached.token;
    this.pending ??= this.fetchToken().finally(() => {
      this.pending = null;
    });
    this.cached = await this.pending;
    return this.cached.token;
  }

  private async fetchToken(): Promise<AccessToken> {
    const assertion = signServiceAccountJwt(this.creds, FIRESTORE_SCOPE, this.now());
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString();
    let res: Response;
    try {
      res = await this.fetchFn(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
        redirect: 'manual',
      });
    } catch {
      throw new SourceError('unreachable', 'The Google token service could not be reached.');
    }
    // Google's text is never passed on: it may quote the request.
    if (res.status !== 200) {
      throw new SourceError(res.status >= 500 ? 'unreachable' : 'auth_failed', 'Google did not issue a token for this service account.');
    }
    let json: any;
    try {
      json = await res.json();
    } catch {
      throw new SourceError('auth_failed', 'Google did not issue a token for this service account.');
    }
    const token = typeof json?.access_token === 'string' ? json.access_token : '';
    const ttl = Number(json?.expires_in);
    if (!token) throw new SourceError('auth_failed', 'Google did not issue a token for this service account.');
    return { token, expiresAt: this.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : TOKEN_LIFETIME_S) };
  }
}
