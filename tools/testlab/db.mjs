/**
 * Throwaway database servers for the specs that need a real one. A fresh PostgreSQL cluster (logical WAL, so the
 * realtime specs run too), a second one that takes TLS connections only, and a MongoDB live in a temporary directory on their own free ports and are removed at the
 * end. Nothing here connects to a server that was already running on the machine.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PG_DIRS = [process.env.PG_BIN, '/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', '/usr/local/opt/postgresql@16/bin'];

const freePort = () =>
  new Promise((ok, no) => {
    const s = createServer();
    s.on('error', no);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });

async function waitPort(port, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const up = await new Promise((r) => { const c = connect(port, '127.0.0.1', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
    if (up) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`nothing answered on port ${port}`);
}

/** A CA, a certificate it signed for 127.0.0.1, and an unrelated CA; false when there is no openssl to make them. */
function makeCertificates(dir) {
  const ssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  try {
    for (const ca of ['ca', 'other-ca']) ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', `${ca}.key`, '-out', `${ca}.crt`, '-subj', `/CN=testlab ${ca}`);
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost');
    writeFileSync(join(dir, 'san'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
    ssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'san', '-out', 'server.crt');
    chmodSync(join(dir, 'server.key'), 0o600);
    return true;
  } catch {
    return false;
  }
}

export async function startDatabases(root) {
  const bin = PG_DIRS.find((d) => d && existsSync(join(d, 'initdb')));
  if (!bin) return { env: {}, reason: 'PostgreSQL 16 is not installed', stop() {} };
  const dir = mkdtempSync(join(tmpdir(), 'bf-testlab-'));
  const children = [];
  const log = join(dir, 'server.log');
  const logFd = openSync(log, 'a');
  const serverOpts = { stdio: ['ignore', logFd, logFd], env: { ...process.env, LC_ALL: 'C' } };
  const stop = () => {
    for (const c of children) try { c.kill('SIGINT'); } catch { /* gone */ }
    // Give the servers a moment to write their last page before the directory goes.
    setTimeout(() => rmSync(dir, { recursive: true, force: true }), 1500);
  };
  try {
    const pgPort = await freePort();
    // Real password checks (the network gate's specs measure them), as on a live server.
    const pwfile = join(dir, 'pw');
    writeFileSync(pwfile, 'pw\n');
    const initdb = (name) =>
      execFileSync(join(bin, 'initdb'), ['-D', join(dir, name), '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${pwfile}`, '-E', 'UTF8', '--locale=C'], { stdio: 'ignore' });
    initdb('pg');
    children.push(spawn(join(bin, 'postgres'), ['-D', join(dir, 'pg'), '-p', String(pgPort), '-c', 'unix_socket_directories=', '-c', 'listen_addresses=127.0.0.1', '-c', 'wal_level=logical', '-c', 'max_replication_slots=20', '-c', 'max_wal_senders=20', '-c', 'max_connections=300', '-c', 'fsync=off'], serverOpts));
    await waitPort(pgPort);
    const url = `postgresql://postgres:pw@127.0.0.1:${pgPort}/postgres`;
    const env = { DATABASE_URL: url, FN_PG_TEST_URL: url, MIGRATION_PG_TEST_URL: url, WAL_PG_TEST_URL: url, PG_GATE_TEST_URL: url, PATH: `${bin}:${process.env.PATH}` };
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: join(root, 'apps/platform-api'), env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
    if (makeCertificates(dir)) {
      const port = await freePort();
      initdb('pgtls');
      writeFileSync(join(dir, 'pgtls', 'pg_hba.conf'), 'hostssl all all all scram-sha-256\nhostssl replication all all scram-sha-256\nhostnossl all all all reject\n');
      children.push(spawn(join(bin, 'postgres'), ['-D', join(dir, 'pgtls'), '-p', String(port), '-c', 'unix_socket_directories=', '-c', 'listen_addresses=127.0.0.1', '-c', 'wal_level=logical', '-c', 'fsync=off', '-c', 'ssl=on', '-c', `ssl_cert_file=${join(dir, 'server.crt')}`, '-c', `ssl_key_file=${join(dir, 'server.key')}`], serverOpts));
      await waitPort(port);
      Object.assign(env, { PG_TLS_TEST_URL: `postgresql://postgres:pw@127.0.0.1:${port}/postgres`, PG_PLAIN_TEST_URL: url, PG_TLS_TEST_CA: join(dir, 'ca.crt') });
    }
    let hasMongo = true;
    try { execFileSync('mongod', ['--version'], { stdio: 'ignore' }); } catch { hasMongo = false; }
    if (hasMongo) {
      const port = await freePort();
      const data = join(dir, 'mongo');
      execFileSync('mkdir', ['-p', data]);
      children.push(spawn('mongod', ['--dbpath', data, '--port', String(port), '--bind_ip', '127.0.0.1', '--quiet'], serverOpts));
      await waitPort(port);
      env.MONGO_TEST_URL = `mongodb://127.0.0.1:${port}`;
    }
    let hasRedis = true;
    try { execFileSync('redis-server', ['--version'], { stdio: 'ignore' }); } catch { hasRedis = false; }
    if (hasRedis) {
      const port = await freePort();
      children.push(spawn('redis-server', ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--dir', dir], serverOpts));
      await waitPort(port);
      env.REDIS_TEST_URL = `redis://127.0.0.1:${port}`;
    }
    return { env, stop };
  } catch (e) {
    const tail = readFileSync(log, 'utf8').slice(-600);
    stop();
    return { env: {}, reason: `${String(e.stderr?.toString() || e.message).slice(-600)} ${tail}`.trim(), stop() {} };
  }
}
