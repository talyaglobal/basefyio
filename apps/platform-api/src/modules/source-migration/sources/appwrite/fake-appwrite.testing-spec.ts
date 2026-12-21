/**
 * A fake Appwrite server for the specs, served over real HTTPS on 127.0.0.1 (serveHttps and the throwaway certificate
 * of the PocketBase fake), so the source is exercised through the real SafeDialer.fetch. It answers the Databases API
 * requests the source sends in the shapes Appwrite documents for its REST API (1.5 and newer: JSON queries; older:
 * text queries): `GET /v1/health/version`, `/v1/databases[/{id}]`, `/collections` (with attributes and indexes),
 * `/attributes` and `/documents` with `limit`, `offset` and `cursorAfter`, a total counted up to 5000, related documents
 * expanded into objects as Appwrite returns them, and Appwrite's error bodies (`{ message, code, type, version }`).
 * Named *-spec.ts so the build leaves it out and jest does not run it as a suite.
 */
import type { FakeAnswer, FakeRequest } from '../pocketbase/fake-pocketbase.testing-spec';

export { loopbackDialer, serveHttps, testCertificate, type FakeHttpsServer, type TestCert } from '../pocketbase/fake-pocketbase.testing-spec';

export const FAKE_PROJECT = 'shop-project';
export const FAKE_KEY = 'standard_1a2b3c4d5e6f7a8b9c0d';

export interface FakeAwCollection {
  /** As the collections listing returns it ($id, name, attributes, indexes, ...). */
  def: Record<string, unknown>;
  documents: Array<Record<string, unknown>>;
}

export interface FakeAwDatabase {
  id: string;
  name: string;
  collections: FakeAwCollection[];
}

export interface FakeAwOptions {
  version?: string;
  projectId?: string;
  apiKey?: string;
  /** The key lacks the documents.read scope: listing documents answers general_unauthorized_scope. */
  noDocumentsScope?: boolean;
  databases: FakeAwDatabase[];
  /** Leave attributes out of the collections listing (they are read from /attributes then). */
  attributesApart?: boolean;
  /** Expand related documents (Appwrite's default); false returns the ids only. */
  expand?: boolean;
  hook?: (req: FakeRequest) => FakeAnswer | undefined;
}

const VERSION = '1.6.1';
const json = (status: number, body: unknown): FakeAnswer => ({ status, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const error = (code: number, type: string, message: string, version = VERSION) => json(code, { message, code, type, version });

/** The queries of a request (`queries[0]=...`), JSON (1.5+) or text (`limit(25)`). */
export function parseQueries(q: URLSearchParams): { list: Array<{ method: string; values: unknown[] }>; text: boolean } {
  const list: Array<{ method: string; values: unknown[] }> = [];
  let text = false;
  for (const [k, v] of q) {
    if (!/^queries\[\d*\]$/.test(k)) continue;
    if (v.startsWith('{')) {
      const o = JSON.parse(v);
      list.push({ method: o.method, values: o.values ?? [] });
    } else {
      text = true;
      const m = /^(\w+)\((.*)\)$/.exec(v);
      if (!m) throw new Error('bad query');
      list.push({ method: m[1], values: [JSON.parse(m[2])] });
    }
  }
  return { list, text };
}

export function attr(key: string, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { key, type, status: 'available', error: '', required: false, array: false, $createdAt: '2024-01-01T00:00:00.000+00:00', $updatedAt: '2024-01-01T00:00:00.000+00:00', ...extra };
}

export function awCollection(id: string, name: string, attributes: Array<Record<string, unknown>>, indexes: Array<Record<string, unknown>> = [], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    $id: id, $createdAt: '2024-01-01T00:00:00.000+00:00', $updatedAt: '2024-01-01T00:00:00.000+00:00', $permissions: [], databaseId: 'main',
    name, enabled: true, documentSecurity: false, attributes, indexes, ...extra,
  };
}

export function awIndex(key: string, type: string, attributes: string[], orders: Array<string | null> = attributes.map(() => 'ASC')): Record<string, unknown> {
  return { key, type, status: 'available', error: '', attributes, lengths: attributes.map(() => 0), orders, $createdAt: '2024-01-01T00:00:00.000+00:00', $updatedAt: '2024-01-01T00:00:00.000+00:00' };
}

export function fakeAppwrite(opts: FakeAwOptions): (req: FakeRequest) => FakeAnswer {
  const version = opts.version ?? VERSION;
  const projectId = opts.projectId ?? FAKE_PROJECT;
  const apiKey = opts.apiKey ?? FAKE_KEY;
  const textQueries = /^1\.[0-4]\./.test(version);
  const find = (dbId: string, colId: string) => opts.databases.find((d) => d.id === dbId)?.collections.find((c) => c.def.$id === colId);
  return (req) => {
    const hooked = opts.hook?.(req);
    if (hooked) return hooked;
    if (req.method !== 'GET') return error(404, 'general_route_not_found', 'The requested route was not found.', version);
    if (req.path === '/v1/health/version') {
      // As Appwrite does: with a key, the route asks for the "public" scope, which keys do not have.
      if (req.headers['x-appwrite-key']) return error(401, 'general_unauthorized_scope', 'app.x@service.example.com (role: applications) missing scope (public)', version);
      return json(200, { version });
    }
    if (req.headers['x-appwrite-project'] !== projectId) return error(404, 'project_not_found', 'Project with the requested ID could not be found.', version);
    if (req.headers['x-appwrite-key'] !== apiKey) return error(401, 'user_unauthorized', 'The current user is not authorized to perform the requested action.', version);
    let q: ReturnType<typeof parseQueries>;
    try {
      q = parseQueries(req.query);
    } catch {
      return error(400, 'general_query_invalid', 'Invalid query.', version);
    }
    if (q.list.length && q.text !== textQueries) return error(400, 'general_query_invalid', 'Invalid query: Syntax error', version);
    const get = (method: string) => q.list.find((x) => x.method === method)?.values[0];
    const limit = Number(get('limit') ?? 25);
    const offset = Number(get('offset') ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) return error(400, 'general_query_invalid', 'Invalid limit.', version);
    const page = <T>(all: T[]) => all.slice(offset, offset + limit);

    if (req.path === '/v1/databases') {
      const all = opts.databases.map((d) => ({ $id: d.id, name: d.name, $createdAt: '2024-01-01T00:00:00.000+00:00', $updatedAt: '2024-01-01T00:00:00.000+00:00', enabled: true }));
      return json(200, { total: all.length, databases: page(all) });
    }
    let m = /^\/v1\/databases\/([^/]+)$/.exec(req.path);
    if (m) {
      const d = opts.databases.find((x) => x.id === decodeURIComponent(m![1]));
      return d ? json(200, { $id: d.id, name: d.name, enabled: true }) : error(404, 'database_not_found', 'Database not found', version);
    }
    m = /^\/v1\/databases\/([^/]+)\/collections$/.exec(req.path);
    if (m) {
      const d = opts.databases.find((x) => x.id === decodeURIComponent(m![1]));
      if (!d) return error(404, 'database_not_found', 'Database not found', version);
      const all = d.collections.map((c) => {
        const def = { ...c.def, databaseId: d.id };
        if (opts.attributesApart) delete (def as Record<string, unknown>).attributes;
        return def;
      });
      return json(200, { total: all.length, collections: page(all) });
    }
    m = /^\/v1\/databases\/([^/]+)\/collections\/([^/]+)\/attributes$/.exec(req.path);
    if (m) {
      const c = find(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      if (!c) return error(404, 'collection_not_found', 'Collection with the requested ID could not be found.', version);
      const all = (c.def.attributes as unknown[]) ?? [];
      return json(200, { total: all.length, attributes: page(all) });
    }
    m = /^\/v1\/databases\/([^/]+)\/collections\/([^/]+)\/documents$/.exec(req.path);
    if (m) {
      const dbId = decodeURIComponent(m[1]);
      const c = find(dbId, decodeURIComponent(m[2]));
      if (!c) return error(404, 'collection_not_found', 'Collection with the requested ID could not be found.', version);
      if (opts.noDocumentsScope) {
        return error(401, 'general_unauthorized_scope', 'app.shop-project@service.example.com (role: applications) missing scope (documents.read)', version);
      }
      let rows = c.documents;
      const after = get('cursorAfter');
      if (after !== undefined) {
        const at = rows.findIndex((r) => r.$id === after);
        if (at < 0) return error(400, 'general_cursor_not_found', `Document '${String(after)}' for the 'cursor' value not found.`, version);
        rows = rows.slice(at + 1);
      }
      const rels = ((c.def.attributes as Array<Record<string, unknown>>) ?? []).filter((a) => a.type === 'relationship');
      const expand = (doc: Record<string, unknown>) => {
        const out: Record<string, unknown> = {
          $id: doc.$id, $createdAt: doc.$createdAt, $updatedAt: doc.$updatedAt, $permissions: [], $databaseId: dbId, $collectionId: c.def.$id, ...doc,
        };
        if (opts.expand === false) return out;
        for (const a of rels) {
          const target = find(dbId, String(a.relatedCollection));
          const load = (id: unknown) => {
            const t = target?.documents.find((x) => x.$id === id);
            return t ? { ...t, $databaseId: dbId, $collectionId: target!.def.$id, $permissions: [] } : id;
          };
          const v = out[a.key as string];
          if (Array.isArray(v)) out[a.key as string] = v.map(load);
          else if (typeof v === 'string') out[a.key as string] = load(v);
        }
        return out;
      };
      return json(200, { total: Math.min(c.documents.length, 5000), documents: rows.slice(0, limit).map(expand) });
    }
    return error(404, 'general_route_not_found', 'The requested route was not found.', version);
  };
}
