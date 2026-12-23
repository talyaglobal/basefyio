import {
  DEFAULT_INDEX_STATEMENT_TIMEOUT_MS,
  DocumentTarget,
  documentWriteProblem,
  indexStatementTimeoutMs,
  isDatabaseUnavailable,
  isValidCollectionName,
  type DocumentRecord,
} from './document-target';
import { documentLimitViolation, validateDocument, MAX_ARRAY_ITEMS } from '../../data-engine/document-validation';
import { STRICT_KEYS_MARKER } from '../../projects/collection-key-policy';
import { collectionFieldIndex, collectionGinIndexName, collectionTableStatements } from '../../projects/collection-ddl';
import { recordNotMigrated, type ImportProgress } from '../progress';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A pool that records every statement; inserts answer rowCount = rows in the statement. */
function fakePool(
  opts: {
    strict?: boolean;
    exists?: boolean;
    clash?: boolean;
    failInsertWith?: (sql: string, params: unknown[]) => boolean;
    failCode?: string;
    indexMissing?: boolean;
  } = {},
) {
  const sql: Array<{ text: string; values?: unknown[] }> = [];
  const query = async (text: string, values?: unknown[]) => {
    sql.push({ text, values });
    if (/obj_description/.test(text)) return { rows: [{ comment: opts.strict === false ? null : STRICT_KEYS_MARKER }] };
    if (/to_regclass/.test(text)) return { rows: [{ rel: opts.exists ? 'nosql.x' : null }] };
    if (/pg_catalog\.pg_class/.test(text)) return { rows: opts.clash ? [{ '?column?': 1 }] : [] };
    if (/^\s*INSERT/.test(text)) {
      if (opts.failInsertWith?.(text, values ?? [])) throw Object.assign(new Error('boom'), opts.failCode === 'none' ? {} : { code: opts.failCode ?? '22P05' });
      return { rows: [], rowCount: (values?.length ?? 0) / 4 };
    }
    if (/COUNT/.test(text)) return { rows: [{ n: 3 }] };
    if (/pg_indexes/.test(text)) return { rows: opts.indexMissing ? [] : [{ '?column?': 1 }] };
    return { rows: [], rowCount: 0 };
  };
  return {
    sql,
    inserts: () => sql.filter((s) => /^\s*INSERT/.test(s.text)),
    pool: { query, connect: async () => ({ query, release: () => undefined }) },
  };
}

const doc = (n: number, data: Record<string, unknown> = { n }): DocumentRecord => ({ id: id(n), sourceId: `d${n}`, data });

function nest(depth: number): Record<string, unknown> {
  let v: Record<string, unknown> = { leaf: 1 };
  for (let i = 1; i < depth; i++) v = { x: v };
  return v;
}

describe('document limits for bulk writes', () => {
  it('agrees with validateDocument on size, depth and arrays', () => {
    const cases: unknown[] = [
      { a: 'x'.repeat(1024 * 1024) },
      nest(8),
      nest(9),
      { list: new Array(MAX_ARRAY_ITEMS).fill(0) },
      { list: new Array(MAX_ARRAY_ITEMS + 1).fill(0) },
      { ok: true },
    ];
    for (const c of cases) {
      let threw = false;
      try {
        validateDocument(c, []);
      } catch {
        threw = true;
      }
      expect(documentLimitViolation(c) !== null).toBe(threw);
    }
  });

  it('names the limit and never includes content', () => {
    expect(documentLimitViolation({ s: 'secret'.repeat(200_000) })).toEqual({ limit: 'size', reason: expect.stringContaining('1024 KB') });
    expect(documentLimitViolation(nest(9))?.limit).toBe('depth');
    expect(documentLimitViolation({ a: new Array(1001).fill(1) })?.limit).toBe('array');
    expect(JSON.stringify(documentLimitViolation({ s: 'secret'.repeat(200_000) }))).not.toContain('secret');
  });

  it('refuses dotted keys only for strict collections, and NUL characters always', () => {
    expect(documentWriteProblem({ 'a.b': 1 }, true)?.why).toBe('key');
    expect(documentWriteProblem({ 'a.b': 1 }, false)).toBeNull();
    expect(documentWriteProblem({ s: 'a\u0000b' }, false)?.why).toBe('nul');
    expect(documentWriteProblem({ deep: [{ k: 'x\u0000' }] }, false)?.why).toBe('nul');
    expect(documentWriteProblem({ ['k\u0000']: 1 }, false)?.why).toBe('nul');
  });

  it('accepts the text "\\u0000" (backslash, u, four zeros): only the real NUL character is refused', () => {
    expect(documentWriteProblem({ s: '\\u0000' }, false)).toBeNull();
    expect(documentWriteProblem({ code: 'printf("\\u0000")', nested: { k: 'a\\u0000b' } }, false)).toBeNull();
  });

  it('accepts only collection names the dashboard accepts', () => {
    expect(isValidCollectionName('users_posts')).toBe(true);
    expect(isValidCollectionName('1users')).toBe(false);
    expect(isValidCollectionName('a-b')).toBe(false);
    expect(isValidCollectionName('a'.repeat(64))).toBe(false);
  });
});

describe('DocumentTarget.insertMany', () => {
  it('skips oversized, too deep and too wide documents, writes the rest, reports ids', async () => {
    const f = fakePool();
    const t = new DocumentTarget(f.pool);
    const res = await t.insertMany('users', [
      doc(1),
      doc(2, { big: 'x'.repeat(1024 * 1024 + 1) }),
      doc(3, nest(9)),
      doc(4, { a: new Array(1001).fill(0) }),
      doc(5),
    ]);
    expect(res.written).toBe(2);
    expect(res.skipped.map((s) => [s.sourceId, s.why])).toEqual([
      ['d2', 'size'],
      ['d3', 'depth'],
      ['d4', 'array'],
    ]);
    const ins = f.inserts();
    expect(ins).toHaveLength(1);
    expect(ins[0].text).toContain('INSERT INTO "nosql"."users" (id, data, created_at, updated_at)');
    expect(ins[0].text).toContain('ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data');
    // Nothing truncated: what goes in is the document as given.
    expect(ins[0].values).toEqual([id(1), JSON.stringify({ n: 1 }), null, null, id(5), JSON.stringify({ n: 5 }), null, null]);
  });

  it('splits into statements by rows and bytes, and keeps the last copy of a repeated id', async () => {
    const f = fakePool();
    const t = new DocumentTarget(f.pool);
    const docs = Array.from({ length: 7 }, (_, i) => doc(i + 1));
    docs.push({ ...doc(1), data: { n: 'again' } });
    const res = await t.insertMany('users', docs, { maxRows: 3 });
    expect(res.written).toBe(7);
    expect(f.inserts().map((s) => (s.values?.length ?? 0) / 4)).toEqual([3, 3, 1]);
    const all = f.inserts().flatMap((s) => s.values ?? []);
    expect(all.filter((v) => v === id(1))).toHaveLength(1);
    expect(all).toContain(JSON.stringify({ n: 'again' }));

    const g = fakePool();
    await new DocumentTarget(g.pool).insertMany('users', [doc(1, { s: 'x'.repeat(50) }), doc(2, { s: 'y'.repeat(50) })], { maxBytes: 60 });
    expect(g.inserts()).toHaveLength(2);
  });

  it('retries a refused statement row by row and reports only the refused row', async () => {
    const f = fakePool({ failInsertWith: (_s, values) => values.includes(id(2)) });
    const res = await new DocumentTarget(f.pool).insertMany('users', [doc(1), doc(2), doc(3)]);
    expect(res.written).toBe(2);
    expect(res.skipped).toEqual([{ sourceId: 'd2', why: 'rejected', reason: expect.any(String) }]);
  });

  it('stops on a database that is gone instead of reporting every document as refused', async () => {
    for (const failCode of ['57P01', '08006', '53300', 'none']) {
      const f = fakePool({ failInsertWith: () => true, failCode });
      await expect(new DocumentTarget(f.pool).insertMany('users', [doc(1), doc(2)])).rejects.toThrow('boom');
    }
    // A permission problem is not about one document either.
    const denied = fakePool({ failInsertWith: () => true, failCode: '42501' });
    await expect(new DocumentTarget(denied.pool).insertMany('users', [doc(1)])).rejects.toThrow('boom');
    // A failure only on the row-by-row retry that is not about the data stops too.
    let calls = 0;
    const later = fakePool({ failInsertWith: () => ++calls > 0, failCode: '22P05' });
    const res = await new DocumentTarget(later.pool).insertMany('users', [doc(1)]);
    expect(res.skipped).toHaveLength(1);
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: '42P07' }))).toBe(false);
  });

  it('carries the source timestamps', async () => {
    const f = fakePool();
    await new DocumentTarget(f.pool).insertMany('users', [
      { ...doc(1), createdAt: '2024-01-02T03:04:05.123456Z', updatedAt: '2024-02-02T00:00:00Z' },
    ]);
    expect(f.inserts()[0].values).toEqual([id(1), '{"n":1}', '2024-01-02T03:04:05.123456Z', '2024-02-02T00:00:00Z']);
  });

  it('refuses ids that are not uuids and names that are not collection names', async () => {
    const t = new DocumentTarget(fakePool().pool);
    await expect(t.insertMany('users', [{ id: "x'; drop", sourceId: 'a', data: {} }])).rejects.toThrow('uuid');
    await expect(t.insertMany('users"; drop', [doc(1)])).rejects.toThrow('Invalid collection name');
  });
});

describe('DocumentTarget.ensureCollection', () => {
  it('creates a missing collection with the dashboard statements, in one transaction', async () => {
    const f = fakePool();
    expect(await new DocumentTarget(f.pool).ensureCollection('users')).toEqual({ created: true });
    const texts = f.sql.map((s) => s.text);
    const begin = texts.indexOf('BEGIN');
    expect(texts.slice(begin + 1, begin + 1 + collectionTableStatements('users').length)).toEqual(collectionTableStatements('users'));
    expect(texts).toContain('COMMIT');
  });

  it('uses an existing collection as it is', async () => {
    const f = fakePool({ exists: true });
    expect(await new DocumentTarget(f.pool).ensureCollection('users')).toEqual({ created: false });
    expect(f.sql.some((s) => /CREATE TABLE/.test(s.text))).toBe(false);
  });

  it('reports a clash with a table instead of creating', async () => {
    const f = fakePool({ clash: true });
    const out = await new DocumentTarget(f.pool).ensureCollection('users');
    expect(out.created).toBe(false);
    expect(out.clash).toContain('A table named "users" already exists');
  });
});

describe('collection index names', () => {
  it('stay as before for ordinary names and stay distinct for long ones that share a prefix', () => {
    expect(collectionGinIndexName('users')).toBe('idx_users_data_gin');
    const a = 'a'.repeat(50) + '_one';
    const b = 'a'.repeat(50) + '_two';
    expect(collectionGinIndexName(a)).not.toBe(collectionGinIndexName(b));
    for (const n of [a, b, 'x'.repeat(63)]) expect(collectionGinIndexName(n).length).toBeLessThanOrEqual(63);
    expect(collectionTableStatements(a).join('\n')).toContain(`"${collectionGinIndexName(a)}"`);
  });
});

describe('field index names', () => {
  it('stay as before when they fit, and stay distinct and within 63 bytes for long collection names', () => {
    expect(collectionFieldIndex('users', ['company'])).toMatchObject({ ok: true, name: 'idx_users_company' });
    const a = 'a'.repeat(58) + '_one';
    const b = 'a'.repeat(58) + '_two';
    const ia = collectionFieldIndex(a, ['company']);
    const ib = collectionFieldIndex(b, ['company']);
    if (!ia.ok || !ib.ok) throw new Error('expected both to be made');
    expect(ia.name).not.toBe(ib.name);
    for (const n of [ia.name, ib.name]) expect(Buffer.byteLength(n)).toBeLessThanOrEqual(63);
    expect(ia.name).toMatch(/^idx_a{50}_[0-9a-f]{8}$/);
    expect(ia.sql).toContain(`"${ia.name}" ON "nosql"."${a}"`);
    // A nested or compound one that does not fit is still refused, as before.
    expect(collectionFieldIndex(a, ['x.y'])).toEqual({ ok: false, reason: 'too-long' });
  });
});

describe('DocumentTarget.ensureIndex', () => {
  it('an index whose name another table already holds counts as not made', async () => {
    const f = fakePool({ indexMissing: true });
    expect(await new DocumentTarget(f.pool as any).ensureIndex('users', ['company'])).toEqual({ ok: false, reason: 'missing', name: 'idx_users_company' });
    const check = f.sql.find((q) => /pg_indexes/.test(q.text))!;
    expect(check.values).toEqual(['nosql', 'users', 'idx_users_company']);
  });

  it('builds the index under its own statement timeout, never without one', async () => {
    const f = fakePool();
    const made = await new DocumentTarget(f.pool as any).ensureIndex('users', ['company'], { timeoutMs: 1234 });
    expect(made.ok).toBe(true);
    const texts = f.sql.map((q) => q.text);
    expect(texts).toContain('SET statement_timeout = 1234');
    expect(texts.some((t) => /statement_timeout = 0/.test(t))).toBe(false);
    expect(texts.indexOf('SET statement_timeout = 1234')).toBeLessThan(texts.findIndex((t) => /CREATE INDEX/.test(t)));
    expect(texts[texts.length - 1]).toBe('RESET statement_timeout');
  });

  it('a build stopped by the timeout is answered as such, not thrown', async () => {
    const f = fakePool();
    const query = f.pool.query;
    const pool = {
      ...f.pool,
      connect: async () => ({
        query: async (text: string, values?: unknown[]) => {
          if (/CREATE INDEX/.test(text)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
          return query(text, values);
        },
        release: () => undefined,
      }),
    };
    expect(await new DocumentTarget(pool as any).ensureIndex('users', ['company'], { timeoutMs: 5 })).toEqual({
      ok: false,
      reason: 'timeout',
      name: 'idx_users_company',
    });
  });

  it('MIGRATION_INDEX_STATEMENT_TIMEOUT_MS: a positive integer, else 10 minutes', () => {
    expect(indexStatementTimeoutMs({})).toBe(DEFAULT_INDEX_STATEMENT_TIMEOUT_MS);
    expect(DEFAULT_INDEX_STATEMENT_TIMEOUT_MS).toBe(600_000);
    expect(indexStatementTimeoutMs({ MIGRATION_INDEX_STATEMENT_TIMEOUT_MS: '30000' })).toBe(30_000);
    for (const bad of ['0', '-5', 'off', '1.5', '']) {
      expect(indexStatementTimeoutMs({ MIGRATION_INDEX_STATEMENT_TIMEOUT_MS: bad })).toBe(DEFAULT_INDEX_STATEMENT_TIMEOUT_MS);
    }
  });
});

describe('recordNotMigrated', () => {
  it('merges entries and keeps a capped sample of ids', () => {
    const p: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
    };
    recordNotMigrated(p, { kind: 'document', name: 'users', count: 15, reason: 'r', ids: Array.from({ length: 15 }, (_, i) => `a${i}`) });
    recordNotMigrated(p, { kind: 'document', name: 'users', count: 15, reason: 'r', ids: Array.from({ length: 15 }, (_, i) => `b${i}`) });
    expect(p.notMigrated).toHaveLength(1);
    expect(p.notMigrated![0].count).toBe(30);
    expect(p.notMigrated![0].ids).toHaveLength(20);
  });
});
