/**
 * A fake Couchbase Query service for the specs: answers the statements the source sends, from documents kept as
 * their raw JSON text (so numbers beyond a double reach the client as the cluster would send them), and records
 * every request (URL, headers, body) so a spec can check the read-only flag, the login and the arguments.
 */

export interface FakeDoc {
  id: string;
  /** Raw JSON text of a JSON document; absent for a binary one. */
  json?: string;
  /** Overrides the encoded size (a document reported larger than it is). */
  size?: number;
}

export interface FakeCollection {
  docs: FakeDoc[];
  /** No index can scan it (error 4000), as a server before 7.6 without a primary index. */
  noIndex?: boolean;
}

export interface FakeClusterOptions {
  version?: string;
  bucket?: string;
  /** The buckets system:buckets lists for this user (default: the one bucket). */
  buckets?: string[];
  /** "scope.collection" → collection. */
  collections: Record<string, FakeCollection>;
  username?: string;
  password?: string;
  roles?: Array<{ role: string; bucket_name?: string }>;
  indexes?: number;
  functions?: number;
  /** Hosts that do not answer (a network failure). */
  downHosts?: string[];
  /** A page above this many rows fails as an answer above the response limit. */
  maxRowsPerAnswer?: number;
  /** Called before each statement; a returned error is thrown (a network failure) or sent (a query error). */
  before?: (statement: string, call: number) => { throw?: unknown; error?: { code: number; msg: string }; status?: number } | void;
}

export interface FakeCall {
  url: string;
  headers: Record<string, string>;
  body: { statement: string; args?: unknown[]; readonly?: boolean; [k: string]: unknown };
}

function keyspaceOf(statement: string): string | null {
  const m = /FROM `([^`]+)`\.`([^`]+)`\.`([^`]+)`/.exec(statement);
  return m ? `${m[2]}.${m[3]}` : null;
}

function sizeOf(d: FakeDoc): number {
  return d.size ?? Buffer.byteLength(d.json ?? 'binary-value');
}

function respond(status: number, text: string): Response {
  return new Response(text, { status, headers: { 'content-type': 'application/json' } });
}

const ok = (results: string[]) => respond(200, `{"requestID":"r","status":"success","results":[${results.join(',')}],"metrics":{}}`);
const fail = (code: number, msg: string) => respond(200, JSON.stringify({ requestID: 'r', status: 'fatal', errors: [{ code, msg }] }));

export function fakeCluster(opts: FakeClusterOptions): { fetch: typeof fetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const bucket = opts.bucket ?? 'travel';
  const user = opts.username ?? 'reader';
  const pass = opts.password ?? 'pw-secret-1';
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ url, headers, body });
    const host = new URL(url).hostname;
    if (opts.downHosts?.includes(host)) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const expected = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    if (headers.authorization !== expected) return respond(401, '');
    const statement: string = body.statement;
    const args: unknown[] = body.args ?? [];
    const hook = opts.before?.(statement, calls.length);
    if (hook?.throw) throw hook.throw;
    if (hook?.status) return respond(hook.status, '');
    if (hook?.error) return fail(hook.error.code, hook.error.msg);

    if (statement === 'SELECT RAW DS_VERSION()') return ok([JSON.stringify(opts.version ?? '7.6.2-3721-enterprise')]);
    if (statement.includes('system:buckets')) {
      const names = [...(opts.buckets ?? [bucket])].sort();
      return ok(names.slice(0, Number(args[0] ?? names.length)).map((n) => JSON.stringify(n)));
    }
    if (statement.includes('system:keyspaces')) {
      if (args[0] !== bucket) return ok([]);
      const rows = Object.keys(opts.collections).map((unit) => {
        const [s, n] = unit.split('.');
        return JSON.stringify({ b: bucket, s, n });
      });
      // The bucket-level entry of the default collection, as the server lists it.
      if (opts.collections['_default._default']) rows.push(JSON.stringify({ n: bucket }));
      return ok(rows);
    }
    if (statement.includes('system:my_user_info')) return ok([JSON.stringify({ id: user, roles: opts.roles ?? [{ role: 'data_reader', bucket_name: bucket }] })]);
    if (statement.includes('system:indexes')) return ok([String(opts.indexes ?? 0)]);
    if (statement.includes('system:functions')) return ok([String(opts.functions ?? 0)]);
    const unit = keyspaceOf(statement);
    const coll = unit ? opts.collections[unit] : undefined;
    if (!coll) return fail(12003, `Keyspace not found in CB datastore: ${unit}`);
    if (statement.startsWith('SELECT RAW COUNT(*)')) return ok([String(coll.docs.length)]);
    if (coll.noIndex) return fail(4000, 'No index available on keyspace');
    const sorted = [...coll.docs].sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
    const after = String(args[0] ?? '');
    const from = sorted.filter((d) => Buffer.compare(Buffer.from(d.id), Buffer.from(after)) > 0);
    if (statement.startsWith('SELECT ENCODED_SIZE(c)')) return ok(from.slice(0, 20).map((d) => JSON.stringify({ z: sizeOf(d) })));
    if (statement.startsWith('SELECT META(c).id AS id')) {
      const maxBytes = Number(args[1]);
      const limit = Number(args[2]);
      if (opts.maxRowsPerAnswer !== undefined && Math.min(limit, from.length) > opts.maxRowsPerAnswer) {
        throw Object.assign(new Error('maxContentLength size of 1000 exceeded'), { code: 'ERR_BAD_RESPONSE' });
      }
      return ok(
        from.slice(0, limit).map((d) => {
          const z = sizeOf(d);
          const t = d.json === undefined ? 'base64' : 'json';
          const doc = t === 'json' && z <= maxBytes ? d.json! : 'null';
          return `{"id":${JSON.stringify(d.id)},"t":"${t}","z":${z},"d":${doc}}`;
        }),
      );
    }
    return fail(3000, `syntax error (fake): ${statement.slice(0, 80)}`);
  };
  return { fetch: fn as typeof fetch, calls };
}

/** Documents `prefix0000`..: `{ "n": i, "name": "<prefix> i" }`. */
export function manyDocs(prefix: string, count: number): FakeDoc[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}${String(i).padStart(4, '0')}`, json: JSON.stringify({ n: i, name: `${prefix} ${i}` }) }));
}
