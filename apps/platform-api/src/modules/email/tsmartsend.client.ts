import { randomUUID } from 'crypto';

/** Where tsmartsend's Resend-shaped sending API lives; override with TSMART_SEND_BASE_URL. */
export const TSMARTSEND_DEFAULT_BASE_URL = 'https://send.tsmart.ai';

/** The page a user opens to create their tsmartsend account and project. */
export const TSMARTSEND_SIGNUP_URL = 'https://app.tsmartsend.com/signup';

/**
 * Error names that mean the key or the account cannot send at all, as opposed
 * to a key that is only limited (a sending-only key reading /domains answers
 * restricted_api_key, a key whose creator lacks a console right answers
 * invalid_permission; both still send).
 */
export const TSMARTSEND_KEY_IS_BAD = new Set([
  'missing_api_key',
  'invalid_api_key',
  'service_disabled',
  'account_suspended',
  'ip_not_allowed',
]);

export interface TsmartsendTarget {
  apiKey: string;
  /** Empty = TSMART_SEND_BASE_URL, then the public default. */
  baseUrl?: string | null;
}

export interface TsmartsendMail extends TsmartsendTarget {
  from: string;
  to: string;
  subject: string;
  html?: string | null;
  text?: string | null;
  replyTo?: string | null;
  /** Only X-…, List-Unsubscribe(-Post), In-Reply-To and References are accepted by the API. */
  headers?: Record<string, string> | null;
  /** Same key on a retry of the same mail makes tsmartsend send it once. */
  idempotencyKey?: string;
}

export interface TsmartsendDomain {
  id: string;
  name: string;
  /** `verified` once ownership, SPF and DKIM were found at the last check. */
  status: string;
  open_tracking?: boolean;
  click_tracking?: boolean;
  records?: Array<{ record: string; name: string; type: string; status: string; value: string; priority?: number }>;
}

export class TsmartsendError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 401/403 mean the key or the sender domain is wrong: retrying cannot help. */
    readonly retryable: boolean,
    /** The API's error name, e.g. `invalid_api_key`, `domain_not_verified`. */
    readonly code: string = '',
  ) {
    super(message);
    this.name = 'TsmartsendError';
  }
}

function baseOf(target: TsmartsendTarget): string {
  return (target.baseUrl?.trim() || process.env.TSMART_SEND_BASE_URL?.trim() || TSMARTSEND_DEFAULT_BASE_URL).replace(
    /\/+$/,
    '',
  );
}

async function request<T>(
  target: TsmartsendTarget,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${baseOf(target)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new TsmartsendError(`tsmartsend unreachable: ${(err as Error).message}`, 0, true);
  }

  if (res.ok) return (await res.json().catch(() => ({}))) as T;
  const detail = (await res.json().catch(() => null)) as { message?: string; name?: string } | null;
  const message = `tsmartsend ${res.status}${detail?.name ? ` ${detail.name}` : ''}: ${detail?.message ?? res.statusText}`;
  throw new TsmartsendError(message, res.status, res.status === 429 || res.status >= 500, detail?.name ?? '');
}

/** Sends one mail through tsmartsend (`POST {base}/emails`, Bearer key). Throws TsmartsendError on any failure. */
export async function sendViaTsmartsend(mail: TsmartsendMail): Promise<{ id?: string }> {
  const body: Record<string, unknown> = {
    from: mail.from,
    to: [mail.to],
    subject: mail.subject,
  };
  if (mail.html) body.html = mail.html;
  if (mail.text) body.text = mail.text;
  if (mail.replyTo) body.reply_to = mail.replyTo;
  if (mail.headers && Object.keys(mail.headers).length) body.headers = mail.headers;

  const json = await request<{ id?: string }>(mail, 'POST', '/emails', body, {
    'idempotency-key': mail.idempotencyKey ?? randomUUID(),
  });
  return { id: json.id };
}

/**
 * The account's sending domain `name` with its status, tracking switches and
 * DNS records, or null when the account does not hold it. Needs a full-access
 * key; a sending-only key gets TsmartsendError `restricted_api_key`.
 */
export async function getTsmartsendDomain(target: TsmartsendTarget, name: string): Promise<TsmartsendDomain | null> {
  const wanted = name.trim().toLowerCase();
  const list = await request<{ data?: TsmartsendDomain[] }>(target, 'GET', '/domains');
  const hit = (list.data ?? []).find((d) => d.name?.toLowerCase() === wanted);
  if (!hit) return null;
  return request<TsmartsendDomain>(target, 'GET', `/domains/${encodeURIComponent(hit.id)}`);
}

/**
 * Switches open and click tracking of a sending domain. Tracking is a domain
 * setting in tsmartsend (there is no per-mail switch), so this is the only way
 * to keep the pixel and the send.tsmart.ai/t/c/ link rewrite out of mail.
 */
export async function setTsmartsendDomainTracking(
  target: TsmartsendTarget,
  domainId: string,
  tracking: { open_tracking: boolean; click_tracking: boolean },
): Promise<void> {
  await request(target, 'PATCH', `/domains/${encodeURIComponent(domainId)}`, tracking);
}
