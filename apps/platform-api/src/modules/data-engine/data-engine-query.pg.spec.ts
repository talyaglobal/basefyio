/** Data Engine queries on a real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set to a throwaway server. */
import * as pg from 'pg';
import { createDataEngine, type DataEngine } from '@basefyio/data-engine';
import { freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { querySuite } from './data-engine-query.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;

(url ? describe : describe.skip)('Data Engine queries on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let engine: DataEngine;
  beforeAll(async () => {
    db = await freshDatabase(url!, 'data_engine_query_test');
    engine = await createDataEngine({
      provider: 'postgres', connectionString: db.url, container: 'x', namespace: 'records',
      maxDocumentKb: 1024, maxNestingDepth: 8, maxArrayItems: 1000,
    });
    // The package resolves `pg` from its own folder; in the test tree it lives in this app's node_modules.
    (engine as any).getPoolFactory = () => pg.Pool;
    await engine.provisionTenant('p1');
  });
  afterAll(async () => {
    await (engine as any)?._close?.();
    await db?.drop();
  });
  querySuite(() => engine);
});
