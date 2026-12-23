jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../sql/sql.service', () => ({ SqlService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../projects/project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: { SQL_CHANGED: 'sql.changed' },
}));

import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { RepoMigrationsService, normalizeRepoPath } from './repo-migrations.service';
import { findTransactionControl } from '../sql/sql-transaction-control';

describe('normalizeRepoPath', () => {
  it('defaults to supabase/migrations and trims slashes', () => {
    expect(normalizeRepoPath(undefined)).toBe('supabase/migrations');
    expect(normalizeRepoPath('/db/migrations/')).toBe('db/migrations');
  });
  it.each(['../secrets', 'a/../b', 'a//b', 'a/./b', 'a b', 'a?x=1', 'a#b', 'https://evil', '%2e%2e'])(
    'refuses %s',
    (p) => expect(() => normalizeRepoPath(p)).toThrow(BadRequestException),
  );
});

describe('findTransactionControl', () => {
  it('finds statements that open or end a transaction', () => {
    expect(findTransactionControl('BEGIN; create table a(); COMMIT;')).toBe('BEGIN');
    expect(findTransactionControl('create table a(); commit')).toBe('COMMIT');
    expect(findTransactionControl('start transaction; select 1')).toBe('START TRANSACTION');
    expect(findTransactionControl('select 1; rollback;')).toBe('ROLLBACK');
  });
  it('allows savepoints, BEGIN ATOMIC bodies and words in strings', () => {
    expect(findTransactionControl('savepoint s; rollback to savepoint s; release s')).toBeNull();
    expect(findTransactionControl('rollback transaction to s')).toBeNull();
    expect(
      findTransactionControl('create function f() returns int language sql begin atomic select 1; end; select 1'),
    ).toBeNull();
    expect(findTransactionControl("insert into t values ('commit'); -- begin")).toBeNull();
    expect(findTransactionControl('do $$ begin perform 1; end $$;')).toBeNull();
  });
  it('finds a COMMIT after a begin-atomic column outside a function body (M1)', () => {
    expect(
      findTransactionControl(
        'CREATE DOMAIN atomic AS int; CREATE TABLE x (begin atomic); COMMIT; INSERT INTO t VALUES (1);',
      ),
    ).toBe('COMMIT');
  });
});

describe('IntegrationsController migration routes', () => {
  it('gates dry-run with db_write like apply (the dry run executes the scripts too)', () => {
    const { IntegrationsController } = require('./integrations.controller');
    const { PLAN_GATE_KEY } = require('../../common/decorators/plan-gate.decorator');
    const proto = IntegrationsController.prototype;
    expect(Reflect.getMetadata(PLAN_GATE_KEY, proto.dryRunRepoMigrations)).toBe('db_write');
    expect(Reflect.getMetadata(PLAN_GATE_KEY, proto.applyRepoMigrations)).toBe('db_write');
  });
});

const project = {
  id: 'p1',
  teamId: 't1',
  status: 'ACTIVE',
  githubToken: 'tok',
  githubOwner: 'acme',
  githubRepo: 'app',
  githubBranch: 'main',
};

function make(opts: { applied?: any[]; dryOk?: boolean; failOn?: string; entries?: any[] | null } = {}) {
  const entries =
    opts.entries === undefined
      ? [
          { name: '20240102_b.sql', path: 'supabase/migrations/20240102_b.sql', sha: 's2', size: 10, type: 'file' },
          { name: 'README.md', path: 'supabase/migrations/README.md', sha: 'r', size: 10, type: 'file' },
          { name: '20240101_a.sql', path: 'supabase/migrations/20240101_a.sql', sha: 's1', size: 10, type: 'file' },
          { name: 'old', path: 'supabase/migrations/old', sha: 'd', size: 0, type: 'dir' },
        ]
      : opts.entries;
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue(project) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    projectRepoMigration: {
      findMany: jest.fn().mockResolvedValue(opts.applied ?? []),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const github = {
    listDirectory: jest.fn().mockResolvedValue(entries),
    getFileText: jest.fn(async (_t: string, _o: string, _r: string, path: string) => `-- ${path}\nselect 1;`),
  };
  const sql = {
    dryRunScripts: jest.fn().mockResolvedValue({ ok: opts.dryOk !== false, results: [] }),
    execute: jest.fn(async (_p: string, text: string) => {
      if (opts.failOn && text.includes(opts.failOn)) throw new BadRequestException('SQL error: boom');
      return {};
    }),
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const locks = new Map<string, string>();
  const redis = {
    set: jest.fn(async (key: string, token: string) => {
      if (locks.has(key)) return null;
      locks.set(key, token);
      return 'OK';
    }),
    eval: jest.fn(async (script: string, _n: number, key: string, token: string) => {
      if (locks.get(key) !== token) return 0;
      if (script.includes("'del'")) locks.delete(key);
      return 1;
    }),
  };
  const svc = new RepoMigrationsService(
    prisma as any,
    github as any,
    sql as any,
    activity as any,
    { getClient: () => redis } as any,
  );
  return { svc, prisma, github, sql, redis, locks };
}

describe('RepoMigrationsService', () => {
  it('lists only .sql files, in name order, with what was applied and what changed since', async () => {
    const { svc } = make({
      applied: [{ path: 'supabase/migrations/20240101_a.sql', gitSha: 'old', appliedAt: new Date(0), appliedBy: 'u' }],
    });
    const res = await svc.list('p1', 'u1');
    expect(res.files.map((f) => f.name)).toEqual(['20240101_a.sql', '20240102_b.sql']);
    expect(res.files[0].applied).toMatchObject({ changedSince: true });
    expect(res.pending).toBe(1);
  });

  it('says so when the folder does not exist', async () => {
    const { svc } = make({ entries: null });
    await expect(svc.list('p1', 'u1', 'db/migrations')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a project without a connected repository', async () => {
    const { svc, prisma } = make();
    prisma.project.findFirst.mockResolvedValue({ ...project, githubToken: null });
    await expect(svc.list('p1', 'u1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses names that are not in the listing and files already applied', async () => {
    const { svc } = make({
      applied: [{ path: 'supabase/migrations/20240101_a.sql', gitSha: 's1', appliedAt: new Date(0), appliedBy: 'u' }],
    });
    await expect(svc.dryRun('p1', 'u1', undefined, ['../../etc/passwd'])).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.dryRun('p1', 'u1', undefined, ['20240101_a.sql'])).rejects.toBeInstanceOf(ConflictException);
  });

  it('applies nothing when the dry run fails', async () => {
    const { svc, sql, prisma } = make({ dryOk: false });
    const res = await svc.apply('p1', 'u1', undefined, ['20240102_b.sql', '20240101_a.sql']);
    expect(res.ok).toBe(false);
    expect(sql.execute).not.toHaveBeenCalled();
    expect(prisma.projectRepoMigration.create).not.toHaveBeenCalled();
  });

  it('applies in name order, records each file and stops at the first failure', async () => {
    const { svc, sql, prisma } = make({ failOn: '20240102_b' });
    const res = await svc.apply('p1', 'u1', undefined, ['20240102_b.sql', '20240101_a.sql']);
    expect(sql.dryRunScripts.mock.calls[0][1].map((s: any) => s.name)).toEqual(['20240101_a.sql', '20240102_b.sql']);
    expect(sql.execute).toHaveBeenCalledTimes(2);
    expect(res.applied).toEqual([
      expect.objectContaining({ name: '20240101_a.sql', ok: true }),
      expect.objectContaining({ name: '20240102_b.sql', ok: false, error: 'SQL error: boom' }),
    ]);
    expect(prisma.projectRepoMigration.create).toHaveBeenCalledTimes(1);
    expect(prisma.projectRepoMigration.create.mock.calls[0][0].data).toMatchObject({
      path: 'supabase/migrations/20240101_a.sql',
      gitSha: 's1',
      repo: 'acme/app',
      ref: 'main',
    });
    expect(res.ok).toBe(false);
  });

  it('runs a file once when two applies arrive together', async () => {
    const { svc, sql, locks } = make();
    const both = await Promise.allSettled([
      svc.apply('p1', 'u1', undefined, ['20240101_a.sql']),
      svc.apply('p1', 'u2', undefined, ['20240101_a.sql']),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    expect(sql.execute).toHaveBeenCalledTimes(1);
    expect(locks.size).toBe(0);
  });

  it('gives the lock back when the run fails, and leaves a lock that is no longer its own', async () => {
    const { svc, sql, locks } = make();
    sql.dryRunScripts.mockRejectedValueOnce(new Error('gone'));
    await expect(svc.apply('p1', 'u1', undefined, ['20240101_a.sql'])).rejects.toThrow('gone');
    expect(locks.size).toBe(0);
    sql.execute.mockImplementationOnce(async () => {
      locks.set('repo-migrations:apply:p1', 'another request');
      return {};
    });
    await svc.apply('p1', 'u1', undefined, ['20240101_a.sql']);
    expect(locks.get('repo-migrations:apply:p1')).toBe('another request');
  });

  it('runs nothing when the lock cannot be taken', async () => {
    const { svc, sql, redis } = make();
    redis.set.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(svc.apply('p1', 'u1', undefined, ['20240101_a.sql'])).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sql.execute).not.toHaveBeenCalled();
  });

  it('says that a file ran when only recording it failed', async () => {
    const { svc, prisma } = make();
    prisma.projectRepoMigration.create.mockRejectedValueOnce(new Error('connection lost'));
    const res = await svc.apply('p1', 'u1', undefined, ['20240101_a.sql', '20240102_b.sql']);
    expect(res.ok).toBe(false);
    expect(res.applied[0]).toMatchObject({ ok: false, error: expect.stringContaining('The file ran') });
    expect(res.applied[1]).toMatchObject({ skipped: true });
  });
});
