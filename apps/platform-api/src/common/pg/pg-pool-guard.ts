/**
 * Keeps one dropped database connection from killing the whole API process.
 *
 * node-postgres pools re-emit an error from an idle connection as an 'error' event on the pool.
 * An EventEmitter with no 'error' listener throws, and an uncaught throw ends the Node process.
 * That is what happened on 2026-12-18 when PostgreSQL was restarted for a probe change: the server
 * closed every idle connection ("terminating connection due to administrator command"), the
 * Drizzle pool had no listener, and both API pods exited, so the site answered 503 for about 30
 * seconds although the database was back within a few seconds.
 *
 * The API creates around thirty pools and only a few of them listen for errors. Rather than rely
 * on every call site, this replaces `pg.Pool` with a subclass that always carries a listener. The
 * broken connection is already removed from the pool by pg-pool before the event is emitted; the
 * next query opens a new one. Call sites that add their own listener keep it.
 *
 * Import this before anything that creates a Pool (it is the first import in main.ts).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pg = require('pg') as { Pool: new (...args: unknown[]) => import('events').EventEmitter };

const GUARDED = Symbol.for('basefyio.pg.pool.guarded');
const WARN_EVERY_MS = 30_000;
let lastWarn = 0;

export function logPoolError(err: unknown, now: number = Date.now(), write: (m: string) => void = console.warn): void {
  if (now - lastWarn < WARN_EVERY_MS) return;
  lastWarn = now;
  const msg = err instanceof Error ? err.message : String(err);
  write(`[pg] idle connection error ignored, the pool will open a new one: ${msg}`);
}

export function installPgPoolGuard(): void {
  const Base = pg.Pool as unknown as new (...args: unknown[]) => import('events').EventEmitter;
  if ((Base as unknown as Record<symbol, boolean>)[GUARDED]) return;

  class GuardedPool extends Base {
    constructor(...args: unknown[]) {
      super(...args);
      this.on('error', (err: unknown) => logPoolError(err));
    }
  }
  (GuardedPool as unknown as Record<symbol, boolean>)[GUARDED] = true;
  pg.Pool = GuardedPool as unknown as typeof pg.Pool;
}

installPgPoolGuard();
