import { createHmac, randomBytes } from 'crypto';
import { performance } from 'perf_hooks';
import { Transform, TransformCallback } from 'stream';

/**
 * The SCRAM-SHA-256 sign-in as the direct listener sees it (feedback #1, database TLS).
 *
 * A user/database pair that is not the project's is answered by the gate itself with PostgreSQL's own mock
 * exchange: the mechanism list, a server-first-message with PostgreSQL's nonce length, a 16-byte salt that is
 * stable per host and user, the iteration count, and in the end `28P01 password authentication failed for user
 * "<name>"` with the fields PostgreSQL sends. No PostgreSQL backend is used for it.
 *
 * So that a malformed message cannot tell the two paths apart either, the gate checks every SCRAM message a client
 * sends with the same parser on both paths (`ScramGuard` in front of PostgreSQL, `MockScramSession` on its own) and
 * answers a malformed one itself, identically. PostgreSQL only ever sees well-formed messages, so the only answers
 * that come from PostgreSQL on a valid pair are success and the same `28P01`.
 */

export const SCRAM_MECHANISM = 'SCRAM-SHA-256';
/** PostgreSQL's SCRAM_RAW_NONCE_LEN and SCRAM_DEFAULT_SALT_LEN. */
const SERVER_NONCE_BYTES = 18;
const SALT_BYTES = 16;
/** PostgreSQL's NAMEDATALEN - 1: longer names are cut before anything is checked. */
const MAX_NAME_BYTES = 63;
/** Longer SCRAM messages are refused on both paths (PostgreSQL's own limit is 65535; real ones are ~100 bytes). */
const MAX_SCRAM_MESSAGE = 4096;

export function frame(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

function int32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n, 0);
  return b;
}

/** AuthenticationSASL as PostgreSQL sends it over plain TCP (no channel binding offered). */
export function authSasl(): Buffer {
  return frame('R', Buffer.concat([int32(10), Buffer.from(`${SCRAM_MECHANISM}\0\0`, 'utf8')]));
}

/** AuthenticationSASLContinue. */
export function authSaslContinue(text: string): Buffer {
  return frame('R', Buffer.concat([int32(11), Buffer.from(text, 'utf8')]));
}

/**
 * NegotiateProtocolVersion, which PostgreSQL sends before the authentication request when the client asks for a
 * protocol minor newer than its own (libpq 18 with `max_protocol_version=latest` asks for 3.2) or names protocol
 * options (`_pq_.*`): it knows none. It names min(requested, newest) as a whole protocol number. Null when there is
 * nothing to negotiate. `newestMinor` is the server's newest 3.x minor (0 for PostgreSQL 16 and 17, 2 for 18).
 */
export function negotiateProtocol(params: Record<string, string>, version = 196608, newestMinor = 0): Buffer | null {
  const names = Object.keys(params).filter((k) => k.startsWith('_pq_.'));
  const requestedMinor = version & 0xffff;
  if (!names.length && requestedMinor <= newestMinor) return null;
  const answer = (3 << 16) | Math.min(requestedMinor, newestMinor);
  return frame('v', Buffer.concat([int32(answer), int32(names.length), ...names.map((n) => Buffer.from(`${n}\0`, 'utf8'))]));
}

/**
 * The newest protocol minor PostgreSQL speaks, learned from real sign-ins so the mock negotiates as it does: a
 * NegotiateProtocolVersion names it, and a sign-in that asked for a newer minor and got none proves at least that
 * one. Starts at 0 (PostgreSQL 16 and 17).
 */
export class ProtocolVersions {
  newestMinor = 0;

  /** After PostgreSQL's first answer to a startup that asked for `requestedVersion` (`negotiated`: its 'v', if any). */
  observe(requestedVersion: number, negotiated: number | null): void {
    const requested = requestedVersion & 0xffff;
    if (negotiated !== null && negotiated >>> 16 === 3 && (negotiated & 0xffff) < requested) this.newestMinor = negotiated & 0xffff;
    else if (requested > this.newestMinor) this.newestMinor = requested;
  }
}

/** A name cut to 63 bytes on a character boundary, as PostgreSQL cuts the startup user name. */
export function clipName(name: string): string {
  const b = Buffer.from(name, 'utf8');
  if (b.length <= MAX_NAME_BYTES) return name;
  let end = MAX_NAME_BYTES;
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString('utf8');
}

/** A protocol error the gate answers itself, the same on both paths. */
function protocolError(message: string, detail?: string): Buffer {
  const fields = ['SFATAL', 'VFATAL', 'C08P01', `M${message}`, ...(detail ? [`D${detail}`] : [])];
  return frame('E', Buffer.from(fields.map((f) => `${f}\0`).join('') + '\0', 'utf8'));
}

/** How PostgreSQL quotes an unexpected character in a SCRAM error. */
const sanitizeChar = (c: number) => (Number.isNaN(c) ? '0x00' : c >= 0x21 && c <= 0x7e ? `'${String.fromCharCode(c)}'` : `0x${c.toString(16).padStart(2, '0')}`);
const malformed = (detail: string) => protocolError('malformed SCRAM message', detail);
const printable = (s: string) => s.length > 0 && /^[\x21-\x2b\x2d-\x7e]+$/.test(s);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type ScramParse<T> = ({ ok: true } & T) | { ok: false; error: Buffer };

/** The client's answer to AuthenticationSASL: a SASLInitialResponse ('p') naming SCRAM-SHA-256. */
export function parseSaslInitial(type: number, body: Buffer): ScramParse<{ gs2: string; clientNonce: string; clientFirstBare: string }> {
  if (type !== 0x70 /* p */) return { ok: false, error: protocolError(`expected SASL response, got message type ${type}`) };
  if (body.length > MAX_SCRAM_MESSAGE) return { ok: false, error: malformed('The message is too long.') };
  const nul = body.indexOf(0);
  if (nul < 0 || body.length < nul + 5) return { ok: false, error: protocolError('invalid message format') };
  if (body.subarray(0, nul).toString('utf8') !== SCRAM_MECHANISM) {
    return { ok: false, error: protocolError('client selected an invalid SASL authentication mechanism') };
  }
  const len = body.readInt32BE(nul + 1);
  const data = body.subarray(nul + 5);
  if (len < 0 || len !== data.length) return { ok: false, error: protocolError('invalid message format') };
  const text = data.toString('utf8');
  const flag = text[0];
  if (flag === 'p') {
    return {
      ok: false,
      error: malformed('The client selected SCRAM-SHA-256 without channel binding, but the SCRAM message includes channel binding data.'),
    };
  }
  if (flag !== 'n' && flag !== 'y') return { ok: false, error: malformed(`Unexpected channel-binding flag "${sanitizeChar(text.charCodeAt(0))}".`) };
  if (text[1] !== ',') return { ok: false, error: malformed('Comma expected.') };
  if (text[2] !== ',') return { ok: false, error: protocolError('client uses authorization identity, but it is not supported') };
  const gs2 = text.slice(0, 3);
  const bare = text.slice(3);
  const m = /^n=([^,]*),r=([^,]*)$/.exec(bare);
  if (!m) return { ok: false, error: malformed('Unexpected attributes in client-first-message.') };
  if (!printable(m[2])) return { ok: false, error: malformed('non-printable characters in SCRAM nonce') };
  return { ok: true, gs2, clientNonce: m[2], clientFirstBare: bare };
}

/** The client-final-message ('p'): channel binding as announced, the whole nonce, a 32-byte proof, nothing else. */
export function parseSaslFinal(type: number, body: Buffer, expected: { gs2: string; nonce: string }): ScramParse<{}> {
  if (type !== 0x70 /* p */) return { ok: false, error: protocolError(`expected SASL response, got message type ${type}`) };
  if (body.length > MAX_SCRAM_MESSAGE) return { ok: false, error: malformed('The message is too long.') };
  const m = /^c=([^,]*),r=([^,]*),p=([^,]*)$/.exec(body.toString('utf8'));
  if (!m) return { ok: false, error: malformed('Unexpected attributes in client-final-message.') };
  if (!BASE64.test(m[1]) || Buffer.from(m[1], 'base64').toString('latin1') !== expected.gs2) {
    return { ok: false, error: protocolError('SCRAM channel binding check failed') };
  }
  if (m[2] !== expected.nonce) return { ok: false, error: protocolError('invalid SCRAM response', 'Nonce does not match.') };
  if (!BASE64.test(m[3]) || Buffer.from(m[3], 'base64').length !== 32) return { ok: false, error: malformed('Malformed proof in client-final-message.') };
  return { ok: true };
}

/** `r=`, `s=`, `i=` of PostgreSQL's server-first-message. */
export function parseServerFirst(text: string): { nonce: string; salt: string; iterations: string } | null {
  const m = /^r=([^,]+),s=([^,]+),i=([0-9]+)$/.exec(text);
  return m ? { nonce: m[1], salt: m[2], iterations: m[3] } : null;
}

/**
 * PostgreSQL's failed sign-in, field by field. It starts as PostgreSQL 16 sends it and then copies the fields of
 * the first real one the gate relays (version, file, line and language follow the server in use).
 */
export class AuthFailureTemplate {
  private fields: Array<[string, string]> = [
    ['S', 'FATAL'],
    ['V', 'FATAL'],
    ['C', '28P01'],
    ['M', 'password authentication failed for user "%s"'],
    ['F', 'auth.c'],
    ['L', '331'],
    ['R', 'auth_failed'],
  ];
  learned = false;

  /** Learn from an ErrorResponse body PostgreSQL sent for `user`; true when it was the sign-in failure. */
  learn(body: Buffer, user: string): boolean {
    const fields: Array<[string, string]> = body
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((f) => [f[0], f.slice(1)]);
    const code = fields.find(([k]) => k === 'C')?.[1];
    const message = fields.find(([k]) => k === 'M')?.[1] ?? '';
    const quoted = `"${user}"`;
    const at = message.lastIndexOf(quoted);
    if (code !== '28P01' || at < 0) return false;
    this.fields = fields.map(([k, v]) => [k, k === 'M' ? `${message.slice(0, at)}"%s"${message.slice(at + quoted.length)}` : v]);
    this.learned = true;
    return true;
  }

  render(user: string): Buffer {
    const text = this.fields.map(([k, v]) => `${k}${k === 'M' ? v.split('%s').join(user) : v}\0`).join('');
    return frame('E', Buffer.from(`${text}\0`, 'utf8'));
  }
}

export type TimingStep = 'first' | 'continue' | 'final';

/**
 * How long PostgreSQL takes for each step of a sign-in, learned from the valid ones the gate relays (the median of
 * the last 15, so one slow or cold sign-in does not skew it), so the mock exchange answers after a comparable time.
 * A sample is up to ±25 % of it.
 */
export class SignInTiming {
  private readonly guess: Record<TimingStep, number>;
  private readonly recent: Record<TimingStep, number[]> = { first: [], continue: [], final: [] };

  constructor(initial: Partial<Record<TimingStep, number>> = {}, private readonly random: () => number = Math.random) {
    // Measured against PostgreSQL 16 on one machine: a fork for the first answer, then under a millisecond.
    this.guess = { first: initial.first ?? 2, continue: initial.continue ?? 0.7, final: initial.final ?? 0.7 };
  }

  observe(step: TimingStep, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > 2_000) return;
    const r = this.recent[step];
    r.push(ms);
    if (r.length > 15) r.shift();
  }

  mean(step: TimingStep): number {
    const r = this.recent[step];
    if (!r.length) return this.guess[step];
    const sorted = [...r].sort((x, y) => x - y);
    return sorted[sorted.length >> 1];
  }

  delay(step: TimingStep): number {
    return Math.max(0, this.mean(step) * (0.75 + 0.5 * this.random()));
  }
}

/**
 * Runs `fn` after `ms` milliseconds with sub-millisecond precision (timers alone wait at least 1 ms): a timer for
 * most of the wait, then a few event-loop turns. Returns a function that cancels it.
 */
export function preciseDelay(ms: number, fn: () => void): () => void {
  const until = performance.now() + ms;
  let cancelled = false;
  let timer: NodeJS.Timeout | null = null;
  const spin = () => {
    if (cancelled) return;
    if (performance.now() >= until) fn();
    else setImmediate(spin);
  };
  if (ms > 2) timer = setTimeout(spin, ms - 1.5);
  else setImmediate(spin);
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}

/** The mock salt and server nonce. The salt is an HMAC of host and user under a secret every replica shares. */
export class ScramMock {
  constructor(
    private readonly secret: Buffer,
    readonly iterations: number = 4096,
  ) {
    if (!secret.length) throw new Error('the mock SCRAM secret is empty');
  }

  salt(host: string, user: string): string {
    return createHmac('sha256', this.secret).update(`scram-mock-salt\0${host}\0${user}`).digest().subarray(0, SALT_BYTES).toString('base64');
  }

  serverFirst(clientNonce: string, host: string, user: string): { text: string; nonce: string } {
    const nonce = clientNonce + randomBytes(SERVER_NONCE_BYTES).toString('base64');
    return { text: `r=${nonce},s=${this.salt(host, user)},i=${this.iterations}`, nonce };
  }
}

/** Splits a byte stream into whole protocol messages (type byte + length). */
export class MessageReader {
  private buf: Buffer = Buffer.alloc(0);

  /** Adds bytes; returns the whole messages now available, or null when a length is impossible. */
  push(chunk: Buffer): Array<{ type: number; body: Buffer; raw: Buffer }> | null {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Array<{ type: number; body: Buffer; raw: Buffer }> = [];
    while (this.buf.length >= 5) {
      const len = this.buf.readUInt32BE(1);
      if (len < 4 || len > MAX_SCRAM_MESSAGE + 64) return null;
      if (this.buf.length < 1 + len) break;
      const raw = Buffer.from(this.buf.subarray(0, 1 + len));
      out.push({ type: raw[0], body: raw.subarray(5), raw });
      this.buf = this.buf.subarray(1 + len);
    }
    return out;
  }

  get leftover(): Buffer {
    return this.buf;
  }
}

/**
 * Between the client and PostgreSQL on a valid pair, while it signs in: passes each SCRAM message on only when the
 * shared parser accepts it, and otherwise calls `onReject` with the gate's answer (exactly what the mock gives), or
 * with null when the client sent Terminate (the mock then just closes).
 * The server side tells it what PostgreSQL asked (`serverSaid`); once PostgreSQL has accepted, refused, or asked
 * for anything but SCRAM, every byte passes unread.
 */
export class ScramGuard extends Transform {
  private state: 'initial' | 'final' | 'pass' = 'initial';
  private gs2 = '';
  private clientNonce = '';
  private serverNonce: string | null = null;
  private readonly reader = new MessageReader();
  private held: Array<{ type: number; body: Buffer; raw: Buffer }> = [];
  private sawRequest = false;
  private stopped = false;

  constructor(
    private readonly onReject: (error: Buffer | null) => void,
    private readonly onForward: (step: TimingStep) => void = () => undefined,
  ) {
    super();
  }

  /** What PostgreSQL sent: an authentication request, or the end of the sign-in. */
  serverSaid(event: { kind: 'sasl' } | { kind: 'continue'; text: string } | { kind: 'done' }): void {
    if (event.kind === 'done') return this.toPass();
    if (event.kind === 'sasl') {
      this.sawRequest = true;
      this.drain();
      return;
    }
    const sf = parseServerFirst(event.text);
    if (!sf || !sf.nonce.startsWith(this.clientNonce)) return this.toPass();
    this.serverNonce = sf.nonce;
    this.drain();
  }

  private toPass(): void {
    if (this.state === 'pass') return;
    this.state = 'pass';
    const rest = [...this.held.map((m) => m.raw), this.reader.leftover];
    this.held = [];
    const bytes = Buffer.concat(rest);
    if (bytes.length && !this.stopped) this.push(bytes);
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    if (this.stopped) return cb();
    if (this.state === 'pass') return cb(null, chunk);
    const msgs = this.reader.push(chunk);
    if (!msgs) {
      this.reject(protocolError('invalid message length'));
      return cb();
    }
    this.held.push(...msgs);
    this.drain();
    cb();
  }

  private drain(): void {
    while (!this.stopped && this.state !== 'pass' && this.held.length) {
      const m = this.held[0];
      // A Terminate while signing in: the client is leaving. The mock just closes, so this path does too (null),
      // instead of letting PostgreSQL answer it with a protocol error.
      if (m.type === 0x58 /* X */) return this.reject(null);
      if (this.state === 'initial') {
        // The client answers only after the request; until then (or if it never comes) nothing is judged.
        if (!this.sawRequest) return;
        const r = parseSaslInitial(m.type, m.body);
        if (!r.ok) return this.reject(r.error);
        this.held.shift();
        this.gs2 = r.gs2;
        this.clientNonce = r.clientNonce;
        this.state = 'final';
        this.push(m.raw);
        this.onForward('continue');
        continue;
      }
      if (this.serverNonce === null) return;
      const r = parseSaslFinal(m.type, m.body, { gs2: this.gs2, nonce: this.serverNonce });
      if (!r.ok) return this.reject(r.error);
      this.held.shift();
      this.push(m.raw);
      this.onForward('final');
      this.state = 'pass';
      const rest = [...this.held.map((x) => x.raw), this.reader.leftover];
      this.held = [];
      const bytes = Buffer.concat(rest);
      if (bytes.length) this.push(bytes);
    }
  }

  private reject(error: Buffer | null): void {
    if (this.stopped) return;
    this.stopped = true;
    this.held = [];
    this.onReject(error);
  }
}
