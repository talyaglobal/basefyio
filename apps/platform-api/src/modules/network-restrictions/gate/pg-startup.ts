/**
 * The first packet a PostgreSQL client sends (frontend/backend protocol 3.0). The gate only needs to know
 * which kind it is and, for a StartupMessage, the database and user it names.
 */

export const SSL_REQUEST_CODE = 80877103;
export const GSSENC_REQUEST_CODE = 80877104;
export const CANCEL_REQUEST_CODE = 80877102;
export const PROTOCOL_3 = 196608; // 3 << 16

/**
 * The longest cancel key PostgreSQL 18 accepts (protocol 3.2 lets the server choose a key of up to 256 bytes; 3.0 keys
 * are 4 bytes). A CancelRequest is 12 bytes plus the key.
 */
export const MAX_CANCEL_KEY_LENGTH = 256;

/** A startup packet larger than this is refused (PostgreSQL itself allows 10000). */
export const MAX_STARTUP_LENGTH = 10000;

export type StartupPacket =
  | { kind: 'ssl'; length: 8 }
  | { kind: 'gssenc'; length: 8 }
  | { kind: 'cancel'; length: number }
  /**
   * `version` is the protocol the client asked for: 3.0 (196608) or a later 3.x minor (libpq 18 with
   * `max_protocol_version=latest` sends 3.2). The gate passes it on unchanged and the server negotiates.
   */
  | { kind: 'startup'; length: number; version: number; params: Record<string, string>; database: string; user: string }
  /** The first byte of a TLS ClientHello: a client using `sslnegotiation=direct` (PostgreSQL 17+). */
  | { kind: 'direct_tls' };

export type StartupParse = { ok: true; packet: StartupPacket } | { ok: false; needMore: true } | { ok: false; needMore: false; error: string };

const need = (): StartupParse => ({ ok: false, needMore: true });
const bad = (error: string): StartupParse => ({ ok: false, needMore: false, error });

export function parseStartupPacket(buf: Buffer): StartupParse {
  if (buf.length === 0) return need();
  if (buf[0] === 0x16) return { ok: true, packet: { kind: 'direct_tls' } };
  if (buf.length < 8) return need();
  const length = buf.readUInt32BE(0);
  if (length < 8 || length > MAX_STARTUP_LENGTH) return bad('invalid startup packet length');
  const code = buf.readUInt32BE(4);
  if (code === SSL_REQUEST_CODE) return length === 8 ? { ok: true, packet: { kind: 'ssl', length: 8 } } : bad('invalid SSLRequest');
  if (code === GSSENC_REQUEST_CODE) return length === 8 ? { ok: true, packet: { kind: 'gssenc', length: 8 } } : bad('invalid GSSENCRequest');
  if (code === CANCEL_REQUEST_CODE) {
    // 4-byte process id plus a key of 4 (protocol 3.0) to 256 bytes (3.2).
    if (length < 16 || length > 12 + MAX_CANCEL_KEY_LENGTH) return bad('invalid CancelRequest');
    return buf.length < length ? need() : { ok: true, packet: { kind: 'cancel', length } };
  }
  // Major version 3, any minor: the server decides (a minor newer than its own gets NegotiateProtocolVersion).
  if (code >>> 16 !== 3) return bad('unsupported protocol version');
  if (buf.length < length) return need();

  // Pairs of NUL-terminated strings, ended by one extra NUL.
  const params: Record<string, string> = {};
  let at = 8;
  const end = length;
  for (;;) {
    if (at >= end) return bad('startup packet is not terminated');
    if (buf[at] === 0) break;
    const kEnd = buf.indexOf(0, at);
    if (kEnd < 0 || kEnd >= end) return bad('startup packet is not terminated');
    const key = buf.subarray(at, kEnd).toString('utf8');
    const vEnd = buf.indexOf(0, kEnd + 1);
    if (vEnd < 0 || vEnd >= end) return bad('startup packet is not terminated');
    const value = buf.subarray(kEnd + 1, vEnd).toString('utf8');
    if (Object.prototype.hasOwnProperty.call(params, key)) return bad(`duplicate startup parameter ${key}`);
    params[key] = value;
    at = vEnd + 1;
  }
  if (at !== end - 1) return bad('trailing bytes after the startup parameters');
  const user = params.user ?? '';
  if (!user) return bad('no user in the startup packet');
  // As in PostgreSQL: the database defaults to the user name.
  const database = params.database || user;
  return { ok: true, packet: { kind: 'startup', length, version: code, params, database, user } };
}

/** A FATAL ErrorResponse the client shows as the connection error. */
export function errorResponse(code: string, message: string): Buffer {
  const fields = Buffer.concat([
    Buffer.from('SFATAL\0', 'utf8'),
    Buffer.from('VFATAL\0', 'utf8'),
    Buffer.from(`C${code}\0`, 'utf8'),
    Buffer.from(`M${message}\0`, 'utf8'),
    Buffer.from([0]),
  ]);
  const head = Buffer.alloc(5);
  head.write('E', 0, 'ascii');
  head.writeUInt32BE(fields.length + 4, 1);
  return Buffer.concat([head, fields]);
}
