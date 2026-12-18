import { Logger } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import * as pg from 'pg';
import {
  installPgIdleErrorGuard,
  pgIdleErrorGuardInstalled,
  PG_IDLE_ERROR_BURST_MS,
  resetPgIdleErrorBursts,
} from './pg-idle-error-guard';

const fatal = () => Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01', severity: 'FATAL' });

describe('pg idle error guard', () => {
  let warn: jest.SpyInstance;

  beforeAll(() => installPgIdleErrorGuard());
  beforeEach(() => {
    resetPgIdleErrorBursts();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    jest.useRealTimers();
  });
  afterAll(() => resetPgIdleErrorBursts());

  it('is installed on the classes every import style reaches', () => {
    expect(pgIdleErrorGuardInstalled()).toBe(true);
    // `new pg.Pool`, `import { Pool } from 'pg'` and `const { Pool } = require('pg')` are the same class.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Pool: Required, Client: RequiredClient } = require('pg');
    expect(Required).toBe(pg.Pool);
    expect(RequiredClient).toBe(pg.Client);
    // The Client a Pool builds for itself is pg.Client too.
    const pool = new pg.Pool({ max: 1 });
    expect((pool as any).Client).toBe(pg.Client);
    void pool.end();
  });

  it('a Pool without an error listener logs a server-side termination instead of throwing', () => {
    const pool = new pg.Pool({ host: 'postgres', database: 'kb_x', user: 'kb_user_x', password: 'secret-pw' });
    expect(() => pool.emit('error', fatal(), {} as any)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('57P01');
    expect(line).toContain('host=postgres db=kb_x');
    expect(line).not.toContain('secret-pw');
    expect(line).not.toContain('kb_user_x');
    void pool.end();
  });

  it('a Client without an error listener logs a network reset instead of throwing', () => {
    const client = new pg.Client({ connectionString: 'postgres://u:secret-pw@db.internal:5432/kb_y' });
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(() => client.emit('error', reset)).not.toThrow();
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('ECONNRESET');
    expect(line).toContain('host=db.internal db=kb_y');
    expect(line).not.toContain('secret-pw');
  });

  it('logs once per burst and reports the count when the burst ends', () => {
    jest.useFakeTimers();
    const pool = new pg.Pool({ host: 'postgres', database: 'kb_z' });
    for (let i = 0; i < 5; i++) pool.emit('error', fatal(), {} as any);
    expect(warn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(PG_IDLE_ERROR_BURST_MS);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1][0])).toMatch(/^4 more idle connection error\(s\) 57P01/);
    pool.emit('error', fatal(), {} as any);
    expect(warn).toHaveBeenCalledTimes(3);
    void pool.end();
  });

  it("an object with its own 'error' listener gets the event as before and the guard stays out", () => {
    const pool = new pg.Pool();
    const seen: unknown[] = [];
    pool.on('error', (e) => seen.push(e));
    const err = fatal();
    expect(pool.emit('error', err, {} as any)).toBe(true);
    expect(seen).toEqual([err]);
    expect(warn).not.toHaveBeenCalled();
    void pool.end();
  });

  it('other events and other emitters are untouched', () => {
    const client = new pg.Client();
    const got: string[] = [];
    client.on('notice', (m: any) => got.push(m));
    expect(client.emit('notice', 'n1')).toBe(true);
    expect(got).toEqual(['n1']);
    const { EventEmitter } = require('events');
    expect(() => new EventEmitter().emit('error', new Error('plain'))).toThrow('plain');
  });

  it('installing twice is harmless', () => {
    const before = pg.Pool.prototype.emit;
    installPgIdleErrorGuard();
    expect(pg.Pool.prototype.emit).toBe(before);
  });
});

describe('pg idle error guard: entry points install it first', () => {
  const ROOT = join(__dirname, '..', '..', '..');
  const INSTALL = /^import '(?:\.\/|\.\.\/src\/)common\/pg\/install-pg-idle-error-guard';$/m;

  /** Index of the first import line that is not one of the allowed predecessors. */
  function installsBeforeOtherImports(file: string, allowedBefore: RegExp[]): boolean {
    const imports = readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => /^import\b/.test(l));
    const at = imports.findIndex((l) => INSTALL.test(l));
    if (at < 0) return false;
    return imports.slice(0, at).every((l) => allowedBefore.some((r) => r.test(l)));
  }

  it('main.ts imports it before anything that can open a connection', () => {
    expect(installsBeforeOtherImports(join(ROOT, 'src', 'main.ts'), [/^import '\.\/mail-provider-env';$/])).toBe(true);
  });

  it('every script that boots the Nest application imports it first', () => {
    const dir = join(ROOT, 'scripts');
    const booting = readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /NestFactory/.test(readFileSync(join(dir, f), 'utf8')));
    expect(booting.length).toBeGreaterThan(0);
    const missing = booting.filter((f) => !installsBeforeOtherImports(join(dir, f), []));
    expect(missing).toEqual([]);
  });
});
