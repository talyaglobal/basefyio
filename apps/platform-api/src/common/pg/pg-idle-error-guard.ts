/**
 * A PostgreSQL restart or failover must not end this process.
 *
 * node-postgres reports a connection that dies while nobody is using it (the server sends FATAL 57P01
 * "terminating connection due to administrator command" on shutdown, or the socket is reset) as an
 * `'error'` event: on the Client, and for a pooled idle client also on the Pool. An EventEmitter with
 * no `'error'` listener throws that error, and from a socket callback that is an uncaught exception:
 * Node exits. That is how both API pods died at the 2026-12-18 database restart.
 *
 * The guard gives every `pg.Pool` and `pg.Client` a default for exactly that case: when an `'error'`
 * is emitted and the object has no `'error'` listener of its own, the error is logged (once per
 * burst) instead of thrown. It is installed on the two prototypes, not on the export bindings, so it
 * holds however the class was reached (`import { Pool } from 'pg'`, `new pg.Pool`, a library that
 * destructured `require('pg')` at load time, the Client a Pool builds internally) and for objects
 * created before the install.
 *
 * What does not change:
 * - A query in flight on the dead connection still rejects for its caller (node-postgres fails the
 *   active and queued queries before it emits `'error'`).
 * - An object with its own `'error'` listener gets the event exactly as before; the guard never runs.
 * - The pool still drops the broken client; the next `pool.query()` opens a new connection.
 * - Every other event, and every other EventEmitter, is untouched.
 *
 * Installed by `install-pg-idle-error-guard.ts`, imported at the top of every entry point that uses pg.
 */
import { Logger } from '@nestjs/common';
import { EventEmitter } from 'events';
import * as pg from 'pg';

/** Errors of one kind within this window are one burst: logged once, then counted. */
export const PG_IDLE_ERROR_BURST_MS = 30_000;

const INSTALLED = Symbol.for('basefyio.pgIdleErrorGuard');
const logger = new Logger('PgIdleError');

type Kind = 'Pool' | 'Client';

interface Burst {
  count: number;
  timer: ReturnType<typeof setTimeout>;
  label: string;
}

const bursts = new Map<string, Burst>();

/** Host and database only: never a user, password or connection string. */
function where(kind: Kind, emitter: any): string {
  const src = kind === 'Pool' ? emitter?.options : emitter;
  let host: unknown = src?.host;
  let database: unknown = src?.database;
  if ((!host || !database) && typeof src?.connectionString === 'string') {
    try {
      const u = new URL(src.connectionString);
      host = host || u.hostname;
      database = database || decodeURIComponent(u.pathname.replace(/^\//, ''));
    } catch {
      /* unparsable: leave it out */
    }
  }
  return [host ? `host=${String(host)}` : '', database ? `db=${String(database)}` : ''].filter(Boolean).join(' ');
}

function describe(err: unknown): { code: string; message: string } {
  const e = err as { code?: unknown; message?: unknown } | null | undefined;
  const code = typeof e?.code === 'string' && e.code ? e.code : 'no-code';
  const message = String(e?.message ?? err ?? 'unknown error')
    // A message never carries a connection string today; strip one anyway rather than log a password.
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://…')
    .slice(0, 200);
  return { code, message };
}

/** Logs the first error of a burst at once and a count of the rest when the burst ends. */
export function reportPgIdleError(kind: Kind, emitter: unknown, err: unknown): void {
  const { code, message } = describe(err);
  const place = where(kind, emitter);
  const key = `${kind}|${code}|${place}`;
  const open = bursts.get(key);
  if (open) {
    open.count++;
    return;
  }
  const label = `${kind} ${place || '(unknown target)'}`;
  logger.warn(
    `idle connection lost on ${label}: ${code} ${message}. ` +
      (kind === 'Pool'
        ? 'The pool dropped it; the next query opens a new connection.'
        : 'This client is closed; its owner reconnects.'),
  );
  const timer = setTimeout(() => {
    const b = bursts.get(key);
    bursts.delete(key);
    if (b && b.count > 0) {
      logger.warn(`${b.count} more idle connection error(s) ${code} on ${b.label} in the last ${PG_IDLE_ERROR_BURST_MS / 1000} s`);
    }
  }, PG_IDLE_ERROR_BURST_MS);
  timer.unref?.();
  bursts.set(key, { count: 0, timer, label });
}

function guard(proto: any, kind: Kind): void {
  if (!proto || proto[INSTALLED]) return;
  const original: (...a: any[]) => boolean = proto.emit ?? EventEmitter.prototype.emit;
  Object.defineProperty(proto, 'emit', {
    configurable: true,
    writable: true,
    enumerable: false,
    value: function guardedEmit(this: EventEmitter, event: string | symbol, ...args: unknown[]): boolean {
      if (event === 'error' && this.listenerCount('error') === 0) {
        reportPgIdleError(kind, this, args[0]);
        return false;
      }
      return original.call(this, event, ...args);
    },
  });
  Object.defineProperty(proto, INSTALLED, { value: true });
}

/** Idempotent. Covers the pg module this file resolves, which is the one the API's code imports. */
export function installPgIdleErrorGuard(mod: { Pool: any; Client: any } = pg as any): void {
  guard(mod.Pool?.prototype, 'Pool');
  guard(mod.Client?.prototype, 'Client');
}

export function pgIdleErrorGuardInstalled(mod: { Pool: any; Client: any } = pg as any): boolean {
  return Boolean(mod.Pool?.prototype?.[INSTALLED] && mod.Client?.prototype?.[INSTALLED]);
}

/** Test hook: close open bursts so the next error logs again. */
export function resetPgIdleErrorBursts(): void {
  for (const b of bursts.values()) clearTimeout(b.timer);
  bursts.clear();
}
