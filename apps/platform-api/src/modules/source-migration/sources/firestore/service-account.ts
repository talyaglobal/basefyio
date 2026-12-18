import { createPrivateKey } from 'crypto';

/**
 * A Google service-account key file, reduced to the three fields a Firestore migration uses. Everything else in the
 * file is ignored on purpose, above all its URLs (`token_uri`, `auth_uri`, `auth_provider_x509_cert_url`,
 * `client_x509_cert_url`, `universe_domain`): the file is user input, and a `token_uri` pointing inside our network
 * would turn the token request into a request we make for them (SSRF). Hosts are fixed in code (google-token.ts,
 * firestore-client.ts).
 */
export interface ServiceAccountCredentials {
  projectId: string;
  clientEmail: string;
  /** PKCS#8 PEM. Secret: sealed in the job, redacted from every log line, cleared after the run. */
  privateKey: string;
}

/** Largest key file accepted (a real one is about 2.3 KB). */
export const MAX_SERVICE_ACCOUNT_BYTES = 16 * 1024;

/**
 * A Google Cloud project id: 6-30 characters, lower-case letters, digits and hyphens, starting with a letter and not
 * ending with a hyphen; older projects may carry a domain prefix ("example.com:my-project"). It becomes a URL path
 * segment, so nothing else passes.
 */
const PROJECT_ID_RE = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)+:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const CLIENT_EMAIL_RE = /^[a-z0-9._%+-]{1,128}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

export class ServiceAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceAccountError';
  }
}

const NOT_A_KEY_FILE =
  'This is not a Google service account key file. Upload the JSON key of a service account (it holds project_id, client_email and private_key).';

export function isProjectId(v: unknown): v is string {
  return typeof v === 'string' && PROJECT_ID_RE.test(v);
}

/**
 * Parse a key file (its text, or the parsed object). Messages name the field that is wrong, never its value.
 */
export function parseServiceAccount(input: unknown): ServiceAccountCredentials {
  let raw: unknown = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_SERVICE_ACCOUNT_BYTES) throw new ServiceAccountError(NOT_A_KEY_FILE);
    try {
      raw = JSON.parse(input);
    } catch {
      throw new ServiceAccountError(NOT_A_KEY_FILE);
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ServiceAccountError(NOT_A_KEY_FILE);
  const o = raw as Record<string, unknown>;
  if (o.type !== undefined && o.type !== 'service_account') throw new ServiceAccountError(NOT_A_KEY_FILE);

  const projectId = typeof o.project_id === 'string' ? o.project_id.trim() : '';
  if (!isProjectId(projectId)) {
    throw new ServiceAccountError('The key file has no valid project_id.');
  }
  const clientEmail = typeof o.client_email === 'string' ? o.client_email.trim() : '';
  if (clientEmail.length > 320 || !CLIENT_EMAIL_RE.test(clientEmail)) {
    throw new ServiceAccountError('The key file has no valid client_email.');
  }
  const privateKey = typeof o.private_key === 'string' ? o.private_key.replace(/\\n/g, '\n').trim() + '\n' : '';
  if (!/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(privateKey)) {
    throw new ServiceAccountError('The key file has no valid private_key.');
  }
  try {
    const key = createPrivateKey({ key: privateKey, format: 'pem' });
    if (key.asymmetricKeyType !== 'rsa') throw new Error('not rsa');
  } catch {
    throw new ServiceAccountError('The key file has no valid private_key.');
  }
  return { projectId, clientEmail, privateKey };
}

/** The three fields as a minimal key file, for sealing into the job (no URLs, nothing else from the upload). */
export function serializeServiceAccount(c: ServiceAccountCredentials): string {
  return JSON.stringify({ type: 'service_account', project_id: c.projectId, client_email: c.clientEmail, private_key: c.privateKey });
}
