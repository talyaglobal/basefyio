// The egress proxy's environment is checked at start (security review 2026-12-17): malformed numeric caps fail closed
// instead of becoming NaN (which switched the cap off), and an unverified TLS hop to the pooler is announced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { dbRouteFromEnv, egressSettingsFromEnv, envInt } from '../src/egress-config.ts';
import { createEgressProxy } from '../src/egress.ts';

// Built at run time: never a literal that looks like a credential.
const KEY = ['egress', 'cfg', 'key', 'x'.repeat(20)].join('-');

test('envInt: default when unset or empty; a whole number in range; anything else throws', () => {
  assert.equal(envInt({}, 'X', 7), 7);
  assert.equal(envInt({ X: '' }, 'X', 7), 7);
  assert.equal(envInt({ X: ' 12 ' }, 'X', 7), 12);
  for (const bad of ['10GB', '1e9', '-1', '0', '1.5', 'NaN', 'Infinity', '0x10', '99999999999999999999']) {
    assert.throws(() => envInt({ X: bad }, 'X', 7), /X must be a whole number/, bad);
  }
  assert.throws(() => envInt({ X: '1001' }, 'X', 7, 1, 1000));
});

test('egress settings: defaults, and every numeric cap fails closed on a malformed value', () => {
  const quiet = () => undefined;
  const d = egressSettingsFromEnv({}, quiet);
  assert.equal(d.maxConnectionsPerProject, 64);
  assert.equal(d.maxTcpConnectionsPerProject, 16);
  assert.equal(d.tcpMaxBytesPerConnection, 1024 ** 3);
  assert.equal(d.tcpBytesPerHour, 4 * 1024 ** 3);
  assert.equal(d.db, undefined);
  const set = egressSettingsFromEnv({ FN_EGRESS_TCP_MAX_BYTES: '1000', FN_EGRESS_TCP_BYTES_PER_HOUR: '3000', FN_EGRESS_MAX_TCP_CONNECTIONS: '2', FN_EGRESS_MAX_CONNECTIONS: '8' }, quiet);
  assert.equal(set.tcpMaxBytesPerConnection, 1000);
  assert.equal(set.tcpBytesPerHour, 3000);
  assert.equal(set.maxTcpConnectionsPerProject, 2);
  assert.equal(set.maxConnectionsPerProject, 8);
  for (const name of ['FN_EGRESS_TCP_MAX_BYTES', 'FN_EGRESS_TCP_BYTES_PER_HOUR', 'FN_EGRESS_MAX_TCP_CONNECTIONS', 'FN_EGRESS_MAX_CONNECTIONS']) {
    assert.throws(() => egressSettingsFromEnv({ [name]: '4GiB' }, quiet), new RegExp(name), name);
  }
  assert.throws(() => egressSettingsFromEnv({ FN_EGRESS_DB_UPSTREAM: 'pgbouncer:6432', FN_EGRESS_DB_CA: '', FN_EGRESS_MAX_DB_CONNECTIONS: 'five' }, quiet), /FN_EGRESS_MAX_DB_CONNECTIONS/);
  assert.throws(() => egressSettingsFromEnv({ FN_EGRESS_TCP_PORTS: '5432,abc' }, quiet), /FN_EGRESS_TCP_PORTS/);
});

test('createEgressProxy refuses a NaN, zero or negative cap passed in code', () => {
  for (const o of [{ tcpBytesPerHour: NaN }, { tcpMaxBytesPerConnection: 0 }, { maxTcpConnectionsPerProject: -1 }, { maxConnectionsPerProject: Infinity }, { idleTimeoutMs: NaN }]) {
    assert.throws(() => createEgressProxy({ key: KEY, log: () => undefined, ...o }), /must be a positive number/, JSON.stringify(o));
  }
});

test('database route: without FN_EGRESS_DB_CA the unverified TLS hop is announced at start; with it, the CA is read', () => {
  const warnings: string[] = [];
  const noCa = dbRouteFromEnv({ FN_EGRESS_DB_UPSTREAM: 'pgbouncer.svc:6432' }, (l) => warnings.push(l));
  assert.deepEqual({ host: noCa?.host, port: noCa?.port, ca: noCa?.ca }, { host: 'pgbouncer.svc', port: 6432, ca: undefined });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /NOT verified/);
  warnings.length = 0;
  const withCa = dbRouteFromEnv({ FN_EGRESS_DB_UPSTREAM: 'pgbouncer.svc:6432', FN_EGRESS_DB_CA: '/etc/fn-db-ca/ca.crt' }, (l) => warnings.push(l), () => Buffer.from('pem'));
  assert.equal(String(withCa?.ca), 'pem');
  assert.equal(warnings.length, 0);
  assert.equal(dbRouteFromEnv({}, (l) => warnings.push(l)), undefined);
  assert.equal(dbRouteFromEnv({ FN_EGRESS_DB_UPSTREAM: 'none' }, (l) => warnings.push(l)), undefined);
  assert.throws(() => dbRouteFromEnv({ FN_EGRESS_DB_UPSTREAM: 'pgbouncer;rm' }, () => undefined), /host:port/);
  assert.equal(warnings.length, 0);
});

test('the proxy process refuses to start with a malformed cap (exit 1, the variable named)', () => {
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../src/main.ts')], {
    env: { PATH: process.env.PATH, FN_ROLE: 'egress', FN_EGRESS_KEY: KEY, PORT: '0', HOST: '127.0.0.1', FN_EGRESS_TCP_BYTES_PER_HOUR: '4GiB' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /FN_EGRESS_TCP_BYTES_PER_HOUR/);
});
