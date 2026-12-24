import { BadRequestException, NotFoundException } from '@nestjs/common';
import { databaseCallFailed, isDatabaseUnavailable } from './database-unavailable';

const e = (message: string, extra: object = {}) => Object.assign(new Error(message), extra);

describe('a database that is away is not a bad request', () => {
  it.each([
    e('terminating connection due to administrator command', { code: '57P01' }),
    e('the database system is starting up', { code: '57P03' }),
    e('sorry, too many clients already', { code: '53300' }),
    e('Connection terminated unexpectedly'),
    e('timeout exceeded when trying to connect'),
    e('query_wait_timeout', { code: '08P01' }),
    e('connect ECONNREFUSED 10.0.0.1:6432', { code: 'ECONNREFUSED', syscall: 'connect', port: 6432 }),
    e("Can't reach database server", { name: 'PrismaClientInitializationError', errorCode: 'P1001' }),
    e('getaddrinfo', { name: 'MongoServerSelectionError' }),
  ])('%s', (err) => {
    expect(isDatabaseUnavailable(err)).toBe(true);
    const read = databaseCallFailed('Query failed', err);
    expect(read.getStatus()).toBe(503);
    expect(read.getResponse()).toMatchObject({ code: 'database_unavailable', details: { retryAfterSeconds: 5 } });
    expect(JSON.stringify(read.getResponse())).not.toMatch(/10\.0\.0\.1|terminat/);
    const write = databaseCallFailed('Insert failed', err, true);
    expect(write.getStatus()).toBe(503);
    expect(write.message).toMatch(/Check whether the change was saved/);
    expect(write.getResponse()).not.toHaveProperty('details.retryAfterSeconds'); // never "just send it again"
  });

  it.each([
    e('invalid input syntax for type integer: "x"', { code: '22P02' }),
    e('bind message supplies 1 parameters, but prepared statement "" requires 2', { code: '08P01' }),
    e('canceling statement due to statement timeout', { code: '57014' }),
    e('duplicate key', { code: '23505' }),
  ])('%s stays a 400 with the reason', (err) => {
    expect(isDatabaseUnavailable(err, true)).toBe(false);
    const out = databaseCallFailed('Insert failed', err);
    expect(out).toBeInstanceOf(BadRequestException);
    expect(out.message).toBe(`Insert failed: ${err.message}`);
    expect(out.getResponse()).toMatchObject({ code: 'DATABASE_CALL_FAILED', details: { action: 'insert_failed', reason: err.message } });
  });

  it('names the action, and beside it the table that was to be created', () => {
    const out = databaseCallFailed('Failed to create table "orders"', e('syntax error'));
    expect(out.getResponse()).toMatchObject({ details: { action: 'failed_to_create_table', named: 'yes', table: 'orders' } });
    expect(databaseCallFailed('Query failed', e('x')).getResponse()).toMatchObject({ details: { action: 'query_failed', named: 'no', reason: 'x' } });
  });

  it('keeps an answer that was already chosen, and leaves other services out of it', () => {
    const nf = new NotFoundException('gone');
    expect(databaseCallFailed('x', nf)).toBe(nf);
    expect(isDatabaseUnavailable(e('connect', { code: 'ECONNREFUSED', syscall: 'connect', port: 8080 }))).toBe(false);
    expect(isDatabaseUnavailable(null)).toBe(false);
  });
});
