/**
 * A fake PocketBase server for the specs, served over real HTTPS on 127.0.0.1 with a throwaway certificate for
 * pb.example.com, so the source is exercised through the real SafeDialer.fetch (name check, pinned address, verified
 * TLS, no redirect, size cap). It answers the requests the source sends, from collections in the API shape of
 * PocketBase 0.23+ (or the older `schema` shape), and records every request (method, path, query, headers, body).
 * Named *-spec.ts so the build leaves it out and jest does not run it as a suite.
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer, type Server } from 'https';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { LoopbackDialer } from '../postgres/loopback-dialer.testing-spec';

export interface TestCert {
  key: string;
  cert: string;
}

/** A self-signed certificate for `names` (openssl); null when openssl is not installed. */
export function testCertificate(names: string[] = ['pb.example.com']): TestCert | null {
  const dir = mkdtempSync(join(tmpdir(), 'pb-cert-'));
  try {
    const key = join(dir, 'k.pem');
    const cert = join(dir, 'c.pem');
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '2',
        '-subj', `/CN=${names[0]}`, '-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The safe dialer as production builds it, with every name answering 127.0.0.1 and loopback allowed. */
export function loopbackDialer(): LoopbackDialer {
  return new LoopbackDialer(false, async () => [{ address: '127.0.0.1', family: 4 }]);
}

export interface FakePbCollection {
  /** The collection as GET /api/collections lists it (id, name, type, fields or schema, indexes, rules). */
  def: Record<string, unknown>;
  records: Array<Record<string, unknown>>;
}

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface FakeAnswer {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

export interface FakePbOptions {
  email?: string;
  password?: string;
  /** Before 0.23: no superusers (404), admins sign in at /api/admins. */
  legacy?: boolean;
  collections: FakePbCollection[];
  /** perPage above this is cut to it. */
  maxPerPage?: number;
  /** Answer a request yourself (a redirect, a huge body, an error). */
  hook?: (req: FakeRequest) => FakeAnswer | void;
}

export const FAKE_TOKEN = 'pbtok-header.fake-superuser-token.sig';

const json = (status: number, value: unknown): FakeAnswer => ({ status, body: JSON.stringify(value), headers: { 'content-type': 'application/json' } });

/** The value of `id>"..."` with PocketBase's escapes undone; null for any other filter. */
function afterId(filter: string | null): string | null {
  if (!filter) return null;
  const m = /^id>"((?:[^"\\]|\\.)*)"$/.exec(filter);
  return m ? m[1].replace(/\\(.)/g, '$1') : null;
}

export function fakePocketbase(opts: FakePbOptions): (req: FakeRequest) => FakeAnswer {
  const email = opts.email ?? 'admin@example.com';
  const password = opts.password ?? 'Sup3r-Secret-PB!';
  return (req) => {
    const hooked = opts.hook?.(req);
    if (hooked) return hooked;
    const signIn = (path: string) => {
      if ((path === '/api/admins/auth-with-password') !== !!opts.legacy) return json(404, { status: 404, message: 'The requested resource wasn\'t found.', data: {} });
      let b: Record<string, unknown> = {};
      try {
        b = JSON.parse(req.body);
      } catch {
        /* empty */
      }
      if (b.identity !== email || b.password !== password) return json(400, { status: 400, message: 'Failed to authenticate.', data: {} });
      return json(200, { token: FAKE_TOKEN, [opts.legacy ? 'admin' : 'record']: { id: 'su1', email } });
    };
    if (req.method === 'POST' && (req.path === '/api/collections/_superusers/auth-with-password' || req.path === '/api/admins/auth-with-password')) {
      return signIn(req.path);
    }
    if (req.headers.authorization !== FAKE_TOKEN) return json(401, { status: 401, message: 'The request requires valid record authorization token.', data: {} });
    if (req.method !== 'GET') return json(405, { status: 405, message: 'Method not allowed', data: {} });
    if (req.path === '/api/collections') {
      const perPage = Math.min(Number(req.query.get('perPage') ?? 30), 500);
      const page = Number(req.query.get('page') ?? 1);
      const items = opts.collections.map((c) => c.def);
      return json(200, { page, perPage, totalItems: items.length, totalPages: Math.ceil(items.length / perPage), items: items.slice((page - 1) * perPage, page * perPage) });
    }
    const m = /^\/api\/collections\/([^/]+)\/records$/.exec(req.path);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const coll = opts.collections.find((c) => c.def.name === name || c.def.id === name);
      if (!coll) return json(404, { status: 404, message: 'Missing collection context.', data: {} });
      const perPage = Math.min(Number(req.query.get('perPage') ?? 30), opts.maxPerPage ?? 1000);
      const page = Number(req.query.get('page') ?? 1);
      let rows = [...coll.records];
      if (req.query.get('sort') === 'id') rows.sort((a, b) => Buffer.compare(Buffer.from(String(a.id)), Buffer.from(String(b.id))));
      const after = afterId(req.query.get('filter'));
      if (req.query.get('filter') && after === null) return json(400, { status: 400, message: 'Invalid filter.', data: {} });
      if (after !== null) rows = rows.filter((r) => Buffer.compare(Buffer.from(String(r.id)), Buffer.from(after)) > 0);
      const fields = req.query.get('fields');
      const pick = (r: Record<string, unknown>) =>
        fields ? Object.fromEntries(fields.split(',').filter((f) => f in r).map((f) => [f, r[f]])) : { collectionId: coll.def.id, collectionName: name, ...r };
      const items = rows.slice((page - 1) * perPage, page * perPage).map(pick);
      const skip = req.query.get('skipTotal') === '1' || req.query.get('skipTotal') === 'true';
      return json(200, {
        page, perPage, totalItems: skip ? -1 : rows.length, totalPages: skip ? -1 : Math.ceil(rows.length / perPage), items,
      });
    }
    return json(404, { status: 404, message: 'The requested resource wasn\'t found.', data: {} });
  };
}

export interface FakeHttpsServer {
  port: number;
  requests: FakeRequest[];
  close(): Promise<void>;
}

/** `handler` served over HTTPS on 127.0.0.1 with `cert`. */
export async function serveHttps(cert: TestCert, handler: (req: FakeRequest) => FakeAnswer | Promise<FakeAnswer>): Promise<FakeHttpsServer> {
  const requests: FakeRequest[] = [];
  const server: Server = createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const u = new URL(req.url ?? '/', 'https://pb.example.com');
      const r: FakeRequest = { method: String(req.method), path: u.pathname, query: u.searchParams, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(r);
      try {
        const a = await handler(r);
        res.writeHead(a.status, a.headers ?? {});
        res.end(a.body ?? '');
      } catch {
        res.writeHead(500);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ── Collections in the 0.23+ shape ──

const sys = (name: string, extra: Record<string, unknown> = {}) => ({ name, system: true, hidden: false, required: false, ...extra });

export function pbCollection(
  id: string,
  name: string,
  fields: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name,
    type: 'base',
    system: false,
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      sys('id', { type: 'text', primaryKey: true, required: true, pattern: '^[a-z0-9]+$', min: 15, max: 15 }),
      ...fields.map((f) => ({ system: false, hidden: false, required: false, ...f })),
      { name: 'created', type: 'autodate', system: false, hidden: false, onCreate: true, onUpdate: false },
      { name: 'updated', type: 'autodate', system: false, hidden: false, onCreate: true, onUpdate: true },
    ],
    indexes: [],
    ...extra,
  };
}

/** The auth collection PocketBase creates ("users"), with its secret fields. */
export function pbUsers(id = '_pb_users_auth_'): Record<string, unknown> {
  return pbCollection(
    id,
    'users',
    [
      { name: 'password', type: 'password', hidden: true, system: true },
      { name: 'tokenKey', type: 'text', hidden: true, system: true },
      { name: 'email', type: 'email', system: true },
      { name: 'emailVisibility', type: 'bool', system: true },
      { name: 'verified', type: 'bool', system: true },
      { name: 'name', type: 'text' },
      { name: 'avatar', type: 'file', maxSelect: 1 },
    ],
    {
      type: 'auth',
      listRule: 'id = @request.auth.id',
      indexes: [`CREATE UNIQUE INDEX \`idx_tokenKey_${id}\` ON \`users\` (\`tokenKey\`)`, `CREATE UNIQUE INDEX \`idx_email_${id}\` ON \`users\` (\`email\`) WHERE \`email\` != ''`],
    },
  );
}

/** PocketBase's own collections, as a fresh 0.23+ server lists them. */
export function pbSystemCollections(): Array<Record<string, unknown>> {
  return ['_mfas', '_otps', '_externalAuths', '_authOrigins', '_superusers'].map((name, i) => ({
    ...pbCollection(`pbc_sys${i}`, name, [{ name: 'recordRef', type: 'text' }]),
    system: true,
    type: name === '_superusers' ? 'auth' : 'base',
  }));
}
