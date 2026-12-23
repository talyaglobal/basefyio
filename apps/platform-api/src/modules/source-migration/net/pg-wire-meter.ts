/**
 * Limits on what a PostgreSQL source may send to node-postgres (sources/postgres, through SafeDialer.pgPoolConfig).
 *
 * node-postgres keeps a message it has not fully received in a buffer that doubles as it grows (up to the 2 GiB a
 * message header can announce), keeps every row of a result until the result ends, and only knows server-side
 * timeouts, which a hostile server ignores. The meter sits in front of the protocol parser, follows the same
 * message framing on the same bytes, and ends the connection when:
 *  - one message announces more than `maxMessageBytes` (before its body arrives, so nothing is buffered);
 *  - one response (everything up to the next ReadyForQuery, the sign-in included) passes `maxResponseBytes`;
 *  - a query (not a COPY stream) gets no complete answer within `queryTimeoutMs`.
 *
 * COPY is left alone: pg-copy-streams takes the socket's data listener over for the whole COPY and hands it back at
 * a message boundary, so the meter never sees CopyData; the COPY has its own size limit and stall timer.
 */

export type PgWireLimitKind = 'message' | 'response' | 'timeout' | 'protocol';

export interface PgWireLimits {
  maxMessageBytes: number;
  maxResponseBytes: number;
  queryTimeoutMs: number;
  /** The error the connection is ended with; `signedIn` once the server has sent its first ReadyForQuery. */
  error: (kind: PgWireLimitKind, signedIn: boolean) => Error;
}

const READY_FOR_QUERY = 0x5a; // 'Z'

/** Follows the framing (1 type byte, 4 length bytes that count themselves, the body) across chunks. */
export class PgWireMeter {
  private readonly header = Buffer.alloc(5);
  private headerHave = 0;
  private bodyLeft = 0;
  private type = 0;
  private response = 0;
  signedIn = false;

  constructor(private readonly limits: Pick<PgWireLimits, 'maxMessageBytes' | 'maxResponseBytes'>) {}

  /** Null when the chunk may reach the parser; otherwise why the connection must end. */
  feed(chunk: Buffer): PgWireLimitKind | null {
    let i = 0;
    while (i < chunk.length) {
      if (this.bodyLeft > 0) {
        const n = Math.min(this.bodyLeft, chunk.length - i);
        i += n;
        this.bodyLeft -= n;
        this.response += n;
        if (this.response > this.limits.maxResponseBytes) return 'response';
        if (this.bodyLeft === 0) this.messageEnded();
        continue;
      }
      this.header[this.headerHave++] = chunk[i++];
      this.response++;
      if (this.headerHave < 5) continue;
      this.headerHave = 0;
      this.type = this.header[0];
      const length = this.header.readUInt32BE(1);
      if (length < 4) return 'protocol';
      if (length - 4 > this.limits.maxMessageBytes) return 'message';
      this.bodyLeft = length - 4;
      if (this.response + this.bodyLeft > this.limits.maxResponseBytes) return 'response';
      if (this.bodyLeft === 0) this.messageEnded();
    }
    return null;
  }

  private messageEnded(): void {
    if (this.type === READY_FOR_QUERY) {
      this.signedIn = true;
      this.response = 0;
    }
  }
}

type Listener = (...args: any[]) => void;

/**
 * Puts a meter in front of the protocol parser of one node-postgres client and a timer on each of its queries. The
 * parser is attached to the TLS socket once TLS is up (or the plain socket), so the meter reads clear text. The
 * socket keeps exactly one data listener, which pg-copy-streams requires.
 */
export function meterPgClient(client: any, limits: PgWireLimits): void {
  const connection = client?.connection;
  if (!connection || typeof connection.attachListeners !== 'function') return;
  const meter = new PgWireMeter(limits);
  // A client checked out of a pool has no 'error' listener of its own (the pool removes its idle one), so a stream
  // ended below would otherwise raise an uncaught exception. Queries still get the error.
  if (typeof client.on === 'function') client.on('error', () => undefined);
  const attach = connection.attachListeners.bind(connection);
  connection.attachListeners = (stream: any) => {
    const before = new Set<Listener>(stream.listeners('data'));
    attach(stream);
    const parser = (stream.listeners('data') as Listener[]).find((l) => !before.has(l));
    if (!parser) return;
    stream.removeListener('data', parser);
    stream.on('data', function metered(this: unknown, chunk: Buffer) {
      if (stream.destroyed) return;
      const over = meter.feed(chunk);
      if (over) {
        stream.destroy(limits.error(over, meter.signedIn));
        return;
      }
      parser.call(this, chunk);
    });
  };

  const query = client.query.bind(client);
  client.query = (config: any, values?: any, callback?: any) => {
    // A COPY stream (a submittable) runs for as long as the table takes; its own stall timer ends it.
    if (config && typeof config.submit === 'function') return query(config, values, callback);
    const timer = setTimeout(() => {
      const stream = connection.stream;
      if (stream && !stream.destroyed) stream.destroy(limits.error('timeout', meter.signedIn));
    }, limits.queryTimeoutMs);
    timer.unref?.();
    const done = () => clearTimeout(timer);
    if (typeof values === 'function') {
      return query(config, (err: unknown, res: unknown) => {
        done();
        values(err, res);
      });
    }
    if (typeof callback === 'function') {
      return query(config, values, (err: unknown, res: unknown) => {
        done();
        callback(err, res);
      });
    }
    const result = query(config, values);
    if (result && typeof result.then === 'function') result.then(done, done);
    else done();
    return result;
  };
}
