/**
 * Similarity search through a real HNSW index. Runs only with PGVECTOR_TEST_URL set to a throwaway database of
 * its own (it drops and creates tables) that offers pgvector 0.8 or later (CI sets it). With pgvector's defaults both searches came back short: 40 rows for a
 * limit of 100, and next to nothing for a namespace or project holding a small share of the rows.
 */
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { TenantEmbeddingService } from '../tenant-embedding/tenant-embedding.service';
import { VectorStoreService } from './vector-store.service';

const url = process.env.PGVECTOR_TEST_URL;
const d = url ? describe : describe.skip;

d('similarity search through the HNSW index', () => {
  const ROWS = 10_000;
  const DIMS = 32;
  const query = Array.from({ length: DIMS }, (_, i) => ((i * 7) % 10) / 10 + 0.05);
  const literal = `[${query.join(',')}]`;
  const sql = async <T = any>(text: string, params?: unknown[]): Promise<T[]> => {
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      return (await pool.query(text, params)).rows as T[];
    } finally {
      await pool.end();
    }
  };
  const tables = 'kb_embeddings_store, kb_embeddings, embeddings_store, embedding_records';

  const tenant = () => {
    const u = new URL(url!);
    const project = {
      id: 'p1',
      dbHost: u.hostname,
      dbPort: Number(u.port || 5432),
      dbUser: decodeURIComponent(u.username),
      dbPassword: decodeURIComponent(u.password),
      dbName: u.pathname.slice(1),
      pgvectorEnabled: true,
    };
    const svc = new TenantEmbeddingService({} as any, {} as any, {} as any, {} as any, {} as any) as any;
    svc.getProjectWithEmbedding = async () => ({ project, resolved: {} });
    svc.generateEmbeddings = async () => [{ vector: query, tokenCount: 1 }];
    return svc as TenantEmbeddingService;
  };

  beforeAll(async () => {
    await sql('CREATE EXTENSION IF NOT EXISTS vector');
    await sql(`DROP TABLE IF EXISTS ${tables} CASCADE`);
    await sql(`CREATE TABLE kb_embeddings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), n int, content_hash varchar(64), namespace varchar(128), content text, metadata jsonb, token_count int, created_at timestamp DEFAULT now())`);
    await sql(`CREATE TABLE kb_embeddings_store (id uuid PRIMARY KEY REFERENCES kb_embeddings(id) ON DELETE CASCADE, embedding vector(${DIMS}) NOT NULL)`);
    await sql(`CREATE TABLE embedding_records (id text PRIMARY KEY, entity_type text, entity_id text, project_id text, team_id text, metadata jsonb)`);
    await sql(`CREATE TABLE embeddings_store (id text PRIMARY KEY REFERENCES embedding_records(id) ON DELETE CASCADE, embedding vector(${DIMS}) NOT NULL)`);
    // One row in a hundred belongs to the namespace and the project that are searched.
    await sql(`INSERT INTO kb_embeddings (n, content_hash, namespace, content, metadata)
      SELECT i, i::text, CASE WHEN i % 100 = 0 THEN 'rare' ELSE 'common' END, 'text ' || i, jsonb_build_object('lang', CASE WHEN i % 100 = 1 THEN 'tr' ELSE 'en' END)
      FROM generate_series(1, ${ROWS}) i`);
    await sql(`INSERT INTO kb_embeddings_store SELECT e.id, array_agg(random())::real[]::vector FROM kb_embeddings e, generate_series(1, ${DIMS}) GROUP BY e.id`);
    await sql(`INSERT INTO embedding_records SELECT i::text, 'sql_audit_log', i::text, CASE WHEN i % 100 = 0 THEN 'rare' ELSE 'other' END, 't', '{}' FROM generate_series(1, ${ROWS}) i`);
    await sql(`INSERT INTO embeddings_store SELECT r.id, array_agg(random())::real[]::vector FROM embedding_records r, generate_series(1, ${DIMS}) GROUP BY r.id`);
    await sql(`CREATE INDEX ON kb_embeddings_store USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)`);
    await sql(`CREATE INDEX ON embeddings_store USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)`);
    await sql('ANALYZE');
  }, 120_000);

  afterAll(async () => {
    await sql(`DROP TABLE IF EXISTS ${tables} CASCADE`);
  });

  it('shows what the default scan leaves out, so this file notices when it no longer tests anything', async () => {
    const rows = await sql(`SELECT id FROM kb_embeddings_store ORDER BY embedding <=> $1::vector LIMIT 100`, [literal]);
    expect(rows.length).toBeLessThan(100);
  });

  it('returns as many rows as asked for, nearest first', async () => {
    const out = await tenant().search('p1', { query: 'q', limit: 100, threshold: 2 });
    expect(out).toHaveLength(100);
    // The index orders by single-precision distances, the answer carries double ones: two rows closer to each
    // other than that (seen: 7e-9 apart) may change places.
    const stepsBack = out.map((r, i) => (i ? out[i - 1].distance - r.distance : 0)).filter((d) => d > 1e-6);
    expect(stepsBack).toEqual([]);
    expect(out[0].score).toBeCloseTo(1 - out[0].distance);
  });

  it.each([
    ['a namespace', { namespace: 'rare' }, (r: any) => r.namespace === 'rare'],
    ['a metadata filter', { filter: { lang: 'tr' } }, (r: any) => r.metadata.lang === 'tr'],
  ])('finds the rows of %s that holds one row in a hundred', async (_name, opts, matches) => {
    const out = await tenant().search('p1', { query: 'q', limit: 10, threshold: 2, ...opts });
    expect(out).toHaveLength(10);
    expect(out.every(matches)).toBe(true);
  });

  it('keeps the threshold', async () => {
    const all = await tenant().search('p1', { query: 'q', limit: 20, threshold: 2 });
    const cut = all[5].distance;
    const near = await tenant().search('p1', { query: 'q', limit: 20, threshold: cut });
    expect(near.map((r) => r.id)).toEqual(all.slice(0, 5).map((r) => r.id));
  });

  it("finds a project's rows in the platform's shared index", async () => {
    const prisma = new PrismaClient({ datasources: { db: { url } } });
    try {
      const out = await new VectorStoreService(prisma as any).findSimilar(query, { projectId: 'rare', limit: 10, threshold: 2 });
      expect(out).toHaveLength(10);
      expect(out.every((r) => r.projectId === 'rare')).toBe(true);
    } finally {
      await prisma.$disconnect();
    }
  });
});
