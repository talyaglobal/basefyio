import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { coded } from '../errors/coded';

/** Postgres: shutting down, starting up, out of connections. Prisma: not reachable, timed out, closed, pool full. */
const DOWN = new Set(['57P01', '57P02', '57P03', '53300', 'P1001', 'P1002', 'P1008', 'P1017', 'P2024']);
const NETWORK = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);
const MONGO_DOWN = /^Mongo(Network|NetworkTimeout|ServerSelection|NotPrimary|NodeIsRecovering|PoolCleared|WaitQueueTimeout)Error$/;
/** What node-postgres and the connection pooler say without a code of their own (08P01 also covers bad queries). */
const LOST = /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error)|query_wait_timeout|server_login_retry|server conn crashed|no more connections allowed/;

/**
 * Whether the database could not be reached, or went away, rather than refused what was asked. `fromDatabase` says that
 * the error certainly comes from a database call; without it a plain network error counts only on a Postgres port.
 */
export function isDatabaseUnavailable(err: any, fromDatabase = false): boolean {
  if (!err || typeof err !== 'object' || err instanceof HttpException) return false;
  const code = typeof err.code === 'string' ? err.code : typeof err.errorCode === 'string' ? err.errorCode : '';
  if (DOWN.has(code) || /^080(00|01|03|04|06)$/.test(code)) return true;
  if (NETWORK.has(code) && (fromDatabase || (err.syscall === 'connect' && (err.port === 5432 || err.port === 6432)))) return true;
  return MONGO_DOWN.test(String(err.name)) || LOST.test(String(err.message));
}

export const databaseUnavailable = (write = false) =>
  new ServiceUnavailableException({
    code: 'database_unavailable',
    message: write
      ? 'The connection to the database was lost. Check whether the change was saved before you send it again.'
      : 'The database cannot be reached right now. Please try again shortly.',
    details: write ? { access: 'write' } : { access: 'read', retryAfterSeconds: 5 },
  });

/** `Failed to create table "x"` as a word a sentence can be chosen by: `failed_to_create_table`. */
const actionOf = (what: string) => what.replace(/\s*".*"/, '').trim().toLowerCase().replace(/\W+/g, '_');

/** The answer to a failed database call: 503 when the database is away, else 400 with what it said about the request. */
export function databaseCallFailed(what: string, err: any, write = false): HttpException {
  if (err instanceof HttpException) return err;
  // Only a table that is being created is named in the text.
  const table = /"(.*)"/.exec(what)?.[1];
  return isDatabaseUnavailable(err, true) ? databaseUnavailable(write) : new BadRequestException(coded('DATABASE_CALL_FAILED', `${what}: ${err?.message ?? err}`, { action: actionOf(what), reason: String(err?.message ?? err), named: table === undefined ? 'no' : 'yes', ...(table === undefined ? {} : { table }) }));
}
