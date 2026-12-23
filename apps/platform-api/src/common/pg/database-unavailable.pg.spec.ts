import { Pool } from 'pg';
import { databaseCallFailed } from './database-unavailable';

const url = process.env.MIGRATION_PG_TEST_URL;
(url ? describe : describe.skip)('against a real server', () => {
  it('a connection cut in the middle of a statement is a 503, a wrong statement a 400', async () => {
    const pool = new Pool({ connectionString: url, max: 2 });
    pool.on('error', () => undefined);
    const c = await pool.connect();
    c.on('error', () => undefined);
    try {
      const wrong = await c.query('SELECT 1/0').catch((e) => databaseCallFailed('Query failed', e));
      expect(wrong).toMatchObject({ status: 400, message: 'Query failed: division by zero' });
      const { pid } = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0];
      const cut = c.query('SELECT pg_sleep(20)').catch((e) => databaseCallFailed('Query failed', e));
      await pool.query('SELECT pg_terminate_backend($1)', [pid]);
      expect(await cut).toMatchObject({ status: 503 });
      // the session itself is gone now: the next call on it fails without any server code
      expect(await c.query('SELECT 1').catch((e) => databaseCallFailed('Insert failed', e, true))).toMatchObject({ status: 503 });
    } finally {
      c.release(true);
      await pool.end();
    }
    const nobody = new Pool({ connectionString: 'postgresql://x@127.0.0.1:1/x' });
    expect(await nobody.query('SELECT 1').catch((e) => databaseCallFailed('Query failed', e))).toMatchObject({ status: 503 });
    await nobody.end();
  });
});
