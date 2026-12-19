process.env.PGBOUNCER_ADMIN_PASSWORD = 'adm';

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockRejectedValue(new Error('no pooler in tests')),
    end: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PgBouncerService } from './pgbouncer.service';

const HOST = 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc';
const PROJECT_ID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const shared = { id: 'p1', dbName: 'kb_a', dbUser: 'kb_user_a', dbPassword: 'pa', extraRoles: [], team: null };
const compute = (over: Record<string, unknown> = {}) => ({
  id: PROJECT_ID, dbName: 'kb_b', dbUser: 'kb_user_b', dbPassword: 'pb', extraRoles: [], team: null,
  computeTier: 'small', infrastructure: { id: 'i2', pgContainerHost: HOST, pgContainerPort: 5432 },
  ...over,
});

async function rewrite(projects: unknown[], cfg: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pgb-compute-'));
  const all: Record<string, unknown> = { 'pgbouncer.configDir': dir, ...cfg };
  const prisma = { project: { findMany: jest.fn(async () => projects) } };
  const svc = new PgBouncerService(prisma as any, { get: (k: string) => all[k] } as any);
  const warn = jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  await svc.regenerateConfig();
  return { ini: readFileSync(join(dir, 'pgbouncer.ini'), 'utf-8'), userlist: readFileSync(join(dir, 'userlist.txt'), 'utf-8'), warn, svc, dir };
}

function caFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pgb-ca-'));
  const path = join(dir, 'server-ca.crt');
  writeFileSync(path, 'ca');
  return path;
}

describe('pooler routing of reserved compute instances', () => {
  it('without a server CA the project is left out (never unverified), the shared line and the globals are as before', async () => {
    const { ini, userlist, warn } = await rewrite([shared, compute()]);
    expect(ini).toContain('kb_a = host=postgres port=5432 dbname=kb_a\n');
    expect(ini).not.toContain('kb_b');
    expect(ini).not.toContain('server_tls');
    // The login stays in the userlist: only the route is withheld.
    expect(userlist).toContain('"kb_user_b" "pb"');
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/kb_b is on a reserved compute instance/);
  });

  it('with a readable CA it routes to the instance with verify-full, sized for the instance', async () => {
    const ca = caFile();
    const { ini } = await rewrite([shared, compute()], { 'pgbouncer.serverTlsCaFile': ca });
    // small: max_connections 60, 10 kept for the platform, shared by 4 pooler pods.
    expect(ini).toContain(`kb_b = host=${HOST} port=5432 dbname=kb_b pool_size=12 max_db_connections=12\n`);
    expect(ini).toContain('kb_a = host=postgres port=5432 dbname=kb_a\n');
    expect(ini.endsWith(`server_tls_sslmode = verify-full\nserver_tls_ca_file = ${ca}\n`)).toBe(true);
  });

  it('a lower project cap wins; a higher one is held to what the instance can take', async () => {
    const ca = caFile();
    const low = await rewrite([compute({ maxDbConnections: 5 })], { 'pgbouncer.serverTlsCaFile': ca });
    expect(low.ini).toContain('pool_size=5 max_db_connections=5\n');
    const high = await rewrite([compute({ maxDbConnections: 80, computeTier: 'micro' })], { 'pgbouncer.serverTlsCaFile': ca, 'pgbouncer.computePoolerPods': 2 });
    expect(high.ini).toContain('pool_size=15 max_db_connections=15\n');
  });

  it('a CA path that is missing or not a plain path writes nothing and routes nothing', async () => {
    for (const path of ['/nonexistent/ca.crt', 'relative/ca.crt', '/etc/../ca.crt', '/etc/ca.crt\nlisten_port = 1']) {
      const { ini } = await rewrite([shared, compute()], { 'pgbouncer.serverTlsCaFile': path });
      expect(ini).not.toContain('server_tls');
      expect(ini).not.toContain('kb_b');
    }
  });

  it('a Docker instance and a host that only looks similar stay on the shared host', async () => {
    const ca = caFile();
    const { ini } = await rewrite(
      [
        compute({ infrastructure: { id: 'i', pgContainerHost: 'bf-pg-b', pgContainerPort: 5432 } }),
        compute({ id: 'p3', dbName: 'kb_c', infrastructure: { id: 'j', pgContainerHost: 'p-0f1e2d3c4b5a-rw.evil.example.com', pgContainerPort: 5432 } }),
      ],
      { 'pgbouncer.serverTlsCaFile': ca },
    );
    expect(ini).toContain('kb_b = host=postgres port=5432 dbname=kb_b\n');
    expect(ini).toContain('kb_c = host=postgres port=5432 dbname=kb_c\n');
  });

  it('per-pod pool by size and pod count', () => {
    const svc = new PgBouncerService({} as any, { get: () => undefined } as any);
    expect(['micro', 'small', 'medium', 'large', 'xl', 'shared', null].map((t) => svc.computePoolPerPod(t))).toEqual([7, 12, 22, 47, 72, 7, 7]);
  });

  it('an instance host that is not this project\'s own cluster is never routed (warned, left out)', async () => {
    const ca = caFile();
    const { ini, warn } = await rewrite(
      [
        compute({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
        compute({ id: undefined, dbName: 'kb_c' }),
      ],
      { 'pgbouncer.serverTlsCaFile': ca },
    );
    expect(ini).not.toContain('kb_b');
    expect(ini).not.toContain('kb_c');
    expect(ini).not.toContain(HOST);
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/kb_b: database host .* is not this project's compute instance/);
  });

  it('the project id is read on every pass, not only with per-project certificates on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pgb-select-'));
    const prisma = { project: { findMany: jest.fn(async (_args: any) => []) } };
    const svc = new PgBouncerService(prisma as any, { get: (k: string) => (k === 'pgbouncer.configDir' ? dir : undefined) } as any);
    await svc.regenerateConfig();
    expect(prisma.project.findMany.mock.calls[0][0].select.id).toBe(true);
  });
});
