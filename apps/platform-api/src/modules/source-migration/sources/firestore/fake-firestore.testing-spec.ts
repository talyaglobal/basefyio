/**
 * A local fake of the two Google endpoints a Firestore migration calls (the OAuth token endpoint and the Firestore
 * REST API v1), on 127.0.0.1, for specs only. Named *-spec.ts so the build leaves it out and jest does not run it.
 *
 * The migration reaches it only through `transportTo(fake)`, a fetch that rewrites the two fixed https hosts to this
 * server; that fetch is passed in code (FirestoreOpenOptions.transport). No environment variable can point a
 * production process at it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { createPublicKey, generateKeyPairSync, verify } from 'crypto';

export interface FakeDoc {
  fields?: Record<string, any>;
  createTime?: string;
  updateTime?: string;
}

export interface FakeFirestoreOptions {
  projectId?: string;
  /** Relative path → document. Parents that only appear inside longer paths are "missing" documents. */
  docs: Record<string, FakeDoc>;
  /** Public key the token endpoint verifies assertions with; none means any signature is accepted. */
  publicKeyPem?: string;
  /** Answer the first N Firestore requests with this status (429/503 retry tests). */
  failFirst?: { count: number; status: number; retryAfter?: string };
  /** Answer every Firestore request with this status. */
  failAlways?: number;
  /** Token endpoint answer status (default 200). */
  tokenStatus?: number;
}

export interface FakeFirestore {
  url: string;
  projectId: string;
  /** Every request: method, path, parsed body. */
  requests: Array<{ method: string; path: string; body: any }>;
  /** JWT claim sets the token endpoint received. */
  assertions: Array<{ header: any; claims: any; signatureValid: boolean | null }>;
  issuedTokens: string[];
  close(): Promise<void>;
}

export function testServiceAccount(projectId = 'demo-project-1') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    json: {
      type: 'service_account',
      project_id: projectId,
      private_key_id: 'abc123',
      private_key: pem,
      client_email: `migrator@${projectId}.iam.gserviceaccount.com`,
      client_id: '1234567890',
      auth_uri: 'http://169.254.169.254/latest/meta-data/',
      token_uri: 'http://127.0.0.1:1/evil-token',
      auth_provider_x509_cert_url: 'http://10.0.0.1/certs',
      client_x509_cert_url: 'http://localhost/cert',
      universe_domain: 'evil.internal',
    },
    privateKeyPem: pem,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });
}

/** Firestore orders documents by key, segment by segment. */
function compareKeys(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}

export async function startFakeFirestore(opts: FakeFirestoreOptions): Promise<FakeFirestore> {
  const projectId = opts.projectId ?? 'demo-project-1';
  const root = `projects/${projectId}/databases/(default)/documents`;
  const requests: FakeFirestore['requests'] = [];
  const assertions: FakeFirestore['assertions'] = [];
  const issuedTokens: string[] = [];
  let failuresLeft = opts.failFirst?.count ?? 0;

  /** Every document path, real or implied ("missing"). */
  const allPaths = (): Map<string, { missing: boolean }> => {
    const m = new Map<string, { missing: boolean }>();
    for (const p of Object.keys(opts.docs)) {
      m.set(p, { missing: false });
      const parts = p.split('/');
      for (let i = 2; i < parts.length; i += 2) {
        const anc = parts.slice(0, i).join('/');
        if (!m.has(anc)) m.set(anc, { missing: true });
      }
    }
    return m;
  };
  const docsIn = (parent: string, collectionId: string, includeMissing: boolean) => {
    const prefix = parent ? `${parent}/${collectionId}/` : `${collectionId}/`;
    return [...allPaths().entries()]
      .filter(([p, v]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/') && (includeMissing || !v.missing))
      .map(([p, v]) => ({ path: p, missing: v.missing }))
      .sort((a, b) => compareKeys(a.path, b.path));
  };
  const asDoc = (path: string) => {
    const d = opts.docs[path];
    return {
      name: `${root}/${path}`,
      fields: d.fields ?? {},
      createTime: d.createTime ?? '2024-05-01T10:00:00.000000Z',
      updateTime: d.updateTime ?? '2024-05-02T10:00:00.000000Z',
    };
  };
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const url = new URL(req.url ?? '/', 'http://x');
    let body: any = raw;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      /* form body */
    }
    requests.push({ method: req.method ?? '', path: decodeURIComponent(url.pathname) + url.search, body });

    if (url.pathname === '/token') {
      const form = new URLSearchParams(raw);
      const jwt = form.get('assertion') ?? '';
      const [h, c, sig] = jwt.split('.');
      const header = JSON.parse(Buffer.from(h ?? '', 'base64url').toString() || '{}');
      const claims = JSON.parse(Buffer.from(c ?? '', 'base64url').toString() || '{}');
      const signatureValid = opts.publicKeyPem
        ? verify('sha256', Buffer.from(`${h}.${c}`), createPublicKey(opts.publicKeyPem), Buffer.from(sig ?? '', 'base64url'))
        : null;
      assertions.push({ header, claims, signatureValid });
      if ((opts.tokenStatus ?? 200) !== 200 || signatureValid === false || form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
        return send(res, opts.tokenStatus && opts.tokenStatus !== 200 ? opts.tokenStatus : 400, { error: 'invalid_grant', error_description: `bad assertion for ${claims.iss}` });
      }
      const token = `ya29.fake-${issuedTokens.length + 1}-${'t'.repeat(20)}`;
      issuedTokens.push(token);
      return send(res, 200, { access_token: token, expires_in: 3599, token_type: 'Bearer' });
    }

    if (!url.pathname.startsWith('/fs/v1/')) return send(res, 404, { error: 'no route' });
    if (!issuedTokens.includes(String(req.headers.authorization ?? '').replace(/^Bearer /, ''))) {
      return send(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED' } });
    }
    if (opts.failAlways) return send(res, opts.failAlways, { error: { code: opts.failAlways, message: 'internal detail: secret-ish text' } });
    if (failuresLeft > 0) {
      failuresLeft--;
      return send(res, opts.failFirst!.status, { error: { code: opts.failFirst!.status } }, opts.failFirst!.retryAfter ? { 'retry-after': opts.failFirst!.retryAfter } : {});
    }

    const resource = decodeURIComponent(url.pathname.slice('/fs/v1/'.length));
    const [path, method] = resource.includes(':') && resource.lastIndexOf(':') > resource.lastIndexOf(')')
      ? [resource.slice(0, resource.lastIndexOf(':')), resource.slice(resource.lastIndexOf(':'))]
      : [resource, ''];
    if (!path.startsWith(root)) return send(res, 404, { error: { code: 404 } });
    const rel = path.slice(root.length).replace(/^\//, '');

    if (req.method === 'POST' && method === ':listCollectionIds') {
      const prefix = rel ? `${rel}/` : '';
      const ids = new Set<string>();
      for (const p of allPaths().keys()) {
        if (!p.startsWith(prefix)) continue;
        const restParts = p.slice(prefix.length).split('/');
        if (restParts.length >= 2) ids.add(restParts[0]);
      }
      const sorted = [...ids].sort();
      const size = Number(body?.pageSize ?? 300);
      const start = body?.pageToken ? Number(body.pageToken) : 0;
      const page = sorted.slice(start, start + size);
      return send(res, 200, { collectionIds: page, ...(start + size < sorted.length ? { nextPageToken: String(start + size) } : {}) });
    }
    if (req.method === 'POST' && method === ':runQuery') {
      const q = body?.structuredQuery ?? {};
      const collectionId = q.from?.[0]?.collectionId;
      let list = docsIn(rel, collectionId, false).map((d) => d.path);
      const after = q.startAt?.values?.[0]?.referenceValue;
      if (after) list = list.filter((p) => compareKeys(`${root}/${p}`, after) > 0);
      list = list.slice(0, Number(q.limit ?? 1e9));
      // A projection of __name__ only answers names (as Firestore does).
      const namesOnly = (q.select?.fields ?? []).every((f: any) => f?.fieldPath === '__name__') && !!q.select;
      const out = list.map((p) => ({ document: namesOnly ? { name: `${root}/${p}` } : asDoc(p), readTime: '2024-06-01T00:00:00Z' }));
      return send(res, 200, out.length ? out : [{ readTime: '2024-06-01T00:00:00Z' }]);
    }
    if (req.method === 'POST' && method === ':runAggregationQuery') {
      const collectionId = body?.structuredAggregationQuery?.structuredQuery?.from?.[0]?.collectionId;
      const n = docsIn(rel, collectionId, false).length;
      return send(res, 200, [{ result: { aggregateFields: { n: { integerValue: String(n) } } }, readTime: '2024-06-01T00:00:00Z' }]);
    }
    if (req.method === 'GET' && !method) {
      const parts = rel.split('/');
      const collectionId = parts.pop()!;
      const parent = parts.join('/');
      const all = docsIn(parent, collectionId, url.searchParams.get('showMissing') === 'true');
      const size = Number(url.searchParams.get('pageSize') ?? 100);
      const start = Number(url.searchParams.get('pageToken') ?? 0);
      const page = all.slice(start, start + size);
      return send(res, 200, {
        documents: page.map((d) =>
          d.missing || url.searchParams.getAll('mask.fieldPaths').join() === '__name__' ? { name: `${root}/${d.path}` } : asDoc(d.path),
        ),
        ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}),
      });
    }
    // Anything else (a write method) is refused and recorded, so a spec can assert it never happened.
    return send(res, 400, { error: { code: 400, message: `unexpected ${req.method} ${method}` } });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    projectId,
    requests,
    assertions,
    issuedTokens,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * A fetch that sends the two fixed Google hosts to the fake, and records every URL it was asked for. Anything
 * else is refused, so a spec sees an attempt to reach another host as a failure.
 */
export function transportTo(fake: Pick<FakeFirestore, 'url'>): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    urls.push(u.href);
    let target: string;
    if (u.href === 'https://oauth2.googleapis.com/token') target = `${fake.url}/token`;
    else if (u.protocol === 'https:' && u.hostname === 'firestore.googleapis.com') target = `${fake.url}/fs${u.pathname}${u.search}`;
    else throw new Error(`test transport refused ${u.href}`);
    return fetch(target, { ...init, redirect: 'manual' });
  }) as typeof fetch;
  return { fetch: f, urls };
}

/** Firestore REST value helpers for fixtures. */
export const fv = {
  s: (v: string) => ({ stringValue: v }),
  i: (v: number | string) => ({ integerValue: String(v) }),
  d: (v: number | string) => ({ doubleValue: v }),
  b: (v: boolean) => ({ booleanValue: v }),
  n: () => ({ nullValue: null }),
  t: (v: string) => ({ timestampValue: v }),
  g: (lat: number, lng: number) => ({ geoPointValue: { latitude: lat, longitude: lng } }),
  r: (projectId: string, path: string) => ({ referenceValue: `projects/${projectId}/databases/(default)/documents/${path}` }),
  bytes: (b64: string) => ({ bytesValue: b64 }),
  a: (...values: any[]) => ({ arrayValue: { values } }),
  m: (fields: Record<string, any>) => ({ mapValue: { fields } }),
};
