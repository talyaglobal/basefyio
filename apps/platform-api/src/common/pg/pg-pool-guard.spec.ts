import './pg-pool-guard';
import { installPgPoolGuard, logPoolError } from './pg-pool-guard';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pg = require('pg');

describe('pg pool guard', () => {
  it('lets an idle-connection error pass without throwing', () => {
    const pool = new pg.Pool({ connectionString: 'postgres://u:p@127.0.0.1:1/db' });
    expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    return pool.end();
  });

  it('keeps a listener the call site adds', () => {
    const pool = new pg.Pool({ connectionString: 'postgres://u:p@127.0.0.1:1/db' });
    const seen: string[] = [];
    pool.on('error', (e: Error) => seen.push(e.message));
    pool.emit('error', new Error('x'));
    expect(seen).toEqual(['x']);
    return pool.end();
  });

  it('is installed once and pools stay instances of the original behaviour', () => {
    const first = pg.Pool;
    installPgPoolGuard();
    expect(pg.Pool).toBe(first);
    const pool = new pg.Pool({ connectionString: 'postgres://u:p@127.0.0.1:1/db' });
    expect(typeof pool.connect).toBe('function');
    return pool.end();
  });

  it('logs at most one line per window', () => {
    const lines: string[] = [];
    const w = (m: string) => lines.push(m);
    const t = Date.now() + 10 * 60_000; // later than any warning the other tests triggered
    logPoolError(new Error('a'), t, w);
    logPoolError(new Error('b'), t + 500, w);
    logPoolError(new Error('c'), t + 40_000, w);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('a');
  });
});
