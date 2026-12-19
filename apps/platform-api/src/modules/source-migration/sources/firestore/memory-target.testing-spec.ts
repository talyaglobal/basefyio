/**
 * An in-memory stand-in for the project database, answering exactly the statements DocumentTarget sends, so the
 * Firestore run can be exercised end to end without Postgres. The pg-backed spec covers the real database.
 * Named *-spec.ts so the build leaves it out and jest does not run it.
 */
export interface MemoryPool {
  collections: Map<string, Map<string, { data: any; created_at: string | null; updated_at: string | null }>>;
  /** Tables in `public` (to test the name clash). */
  publicTables: Set<string>;
  statements: string[];
  ended: boolean;
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
  connect(): Promise<{ query: MemoryPool['query']; release(): void }>;
  end(): Promise<void>;
}

export function memoryPool(): MemoryPool {
  const collections: MemoryPool['collections'] = new Map();
  const publicTables = new Set<string>();
  const statements: string[] = [];
  const indexes = new Map<string, string>();
  const nameOf = (text: string) => /"nosql"\."([^"]+)"/.exec(text)?.[1] ?? '';
  const pool: MemoryPool = {
    collections,
    publicTables,
    statements,
    ended: false,
    async query(text: string, values: unknown[] = []) {
      statements.push(text);
      if (/to_regclass/.test(text)) {
        const name = /"nosql"\."([^"]+)"/.exec(String(values[0]))?.[1] ?? '';
        return { rows: [{ rel: collections.has(name) ? `nosql.${name}` : null }] };
      }
      if (/pg_catalog\.pg_class/.test(text)) {
        const [schema, name] = values as string[];
        const hit = schema === 'public' && [...publicTables].some((t) => t.toLowerCase() === String(name).toLowerCase());
        return { rows: hit ? [{ '?column?': 1 }] : [] };
      }
      if (/^\s*CREATE TABLE/.test(text)) {
        collections.set(nameOf(text), new Map());
        return { rows: [] };
      }
      if (/obj_description/.test(text)) return { rows: [{ comment: 'basefyio:strict-keys' }] };
      // Index names live in the schema, as in Postgres: IF NOT EXISTS skips a name another table already holds.
      const created = /^\s*CREATE INDEX IF NOT EXISTS "([^"]+)" ON "nosql"\."([^"]+)"/.exec(text);
      if (created) {
        if (!indexes.has(created[1])) indexes.set(created[1], created[2]);
        return { rows: [] };
      }
      if (/pg_indexes/.test(text)) {
        const [, table, name] = values as string[];
        return { rows: indexes.get(name) === table ? [{ '?column?': 1 }] : [] };
      }
      if (/^\s*INSERT INTO/.test(text)) {
        const c = collections.get(nameOf(text));
        if (!c) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
        for (let i = 0; i < values.length; i += 4) {
          c.set(String(values[i]), { data: JSON.parse(String(values[i + 1])), created_at: values[i + 2] as string | null, updated_at: values[i + 3] as string | null });
        }
        return { rows: [], rowCount: values.length / 4 };
      }
      if (/COUNT\(\*\)/.test(text)) {
        const c = collections.get(nameOf(text)) ?? new Map();
        const field = String(values[0]);
        return { rows: [{ n: [...c.values()].filter((r) => field in r.data).length }] };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return { query: pool.query, release: () => undefined };
    },
    async end() {
      pool.ended = true;
    },
  };
  return pool;
}
