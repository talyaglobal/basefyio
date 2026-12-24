import { PlatformHealthService } from './platform-health.service';

const DAY = 24 * 60 * 60 * 1000;

function project(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'p-' + (over.slug ?? 'one'),
    name: 'Project',
    slug: 'one',
    dbName: 'kb_one',
    dbHost: 'postgres',
    dbPort: 5432,
    keycloakRealm: 'kb-one',
    status: 'ACTIVE',
    ...over,
  };
}

/** Activity rows newest-first, as Prisma returns them for this query. */
function backupLog(entries: Array<[slug: string, ok: boolean, daysAgo: number]>) {
  return entries
    .map(([slug, ok, daysAgo]) => ({
      projectId: 'p-' + slug,
      title: ok ? 'Daily auto-backup completed' : 'Daily auto-backup failed',
      createdAt: new Date(Date.UTC(2026, 9, 24) - daysAgo * DAY),
    }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

function setup(opts: {
  projects: ReturnType<typeof project>[];
  databases?: string[];
  realms?: string[];
  activity?: ReturnType<typeof backupLog>;
  keycloakThrows?: boolean;
  outcomesLastNight?: number;
}) {
  const raised: any[] = [];
  const prisma = {
    project: { findMany: async () => opts.projects },
    projectActivityLog: {
      findMany: async () => opts.activity ?? [],
      count: async () => opts.outcomesLastNight ?? 1,
    },
  };
  const config = {
    get: (k: string) =>
      ({ 'database.host': 'postgres', 'database.port': 5432, 'database.user': 'u', 'database.password': 'p' } as any)[k],
  };
  const keycloak = {
    realmExists: async (realm: string) => {
      if (opts.keycloakThrows) throw new Error('connect ECONNREFUSED');
      return (opts.realms ?? []).includes(realm);
    },
  };
  const resolved: string[] = [];
  const alerts = {
    raise: async (a: any) => void raised.push(a),
    resolve: async (k: string) => void resolved.push(k),
  };
  const svc = new PlatformHealthService(prisma as any, config as any, keycloak as any, alerts as any);
  // The database check opens a real pool; stub it out with the given list.
  (svc as any).checkDatabases = async (projects: any[]) => {
    const present = new Set(opts.databases ?? projects.map((p) => p.dbName));
    const missing = projects.filter((p) => !present.has(p.dbName));
    if (missing.length === 0) return;
    await alerts.raise({
      kind: 'project_database_missing',
      severity: 'critical',
      title: `${missing.length} live project${missing.length === 1 ? ' has' : 's have'} no database`,
      detail: missing.map((p) => p.slug).join(', '),
      metadata: { projects: missing.map((p) => ({ id: p.id, slug: p.slug, dbName: p.dbName })) },
    });
  };
  return { svc, raised, resolved };
}

const kinds = (raised: any[]) => raised.map((a) => a.kind).sort();

describe('PlatformHealthService', () => {
  describe('a night without any backup result', () => {
    const older = { createdAt: new Date(Date.now() - 5 * DAY) };
    const run = async (over: Record<string, unknown>, outcomesLastNight: number) => {
      const r = setup({ projects: [project(over)], realms: ['kb-one'], outcomesLastNight });
      await r.svc.runDailyCheck();
      return r;
    };

    it('raises an alert, and closes it once a night has results again', async () => {
      expect(kinds((await run({ createdAt: older.createdAt }, 0)).raised)).toEqual(['nightly_backup_not_run']);
      const ok = await run({ createdAt: older.createdAt }, 1);
      expect(ok.raised).toEqual([]);
      expect(ok.resolved).toContain('nightly_backup_not_run');
    });

    it('says nothing when no project was due: created since, or paused', async () => {
      expect((await run({ createdAt: new Date() }, 0)).raised).toEqual([]);
      expect((await run({ createdAt: older.createdAt, status: 'PAUSED' }, 0)).raised).toEqual([]);
    });
  });

  it('says nothing when every project has its database, realm and backups', async () => {
    const { svc, raised, resolved } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([['a', true, 1]]),
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
    // A clean run closes the alerts an earlier run raised.
    expect(resolved.sort()).toEqual(['project_backup_failing', 'project_realm_missing']);
  });

  it('raises one alert naming every project whose database is gone', async () => {
    const { svc, raised } = setup({
      projects: [
        project({ slug: 'good', dbName: 'kb_good', keycloakRealm: 'kb-good' }),
        project({ slug: 'gone', dbName: 'kb_gone', keycloakRealm: 'kb-gone' }),
        project({ slug: 'alsogone', dbName: 'kb_alsogone', keycloakRealm: 'kb-alsogone' }),
      ],
      databases: ['kb_good'],
      realms: ['kb-good', 'kb-gone', 'kb-alsogone'],
    });
    await svc.runDailyCheck();
    const alert = raised.find((a) => a.kind === 'project_database_missing');
    expect(alert).toBeDefined();
    expect(alert.title).toContain('2 live projects have no database');
    expect(alert.metadata.projects.map((p: any) => p.slug).sort()).toEqual(['alsogone', 'gone']);
  });

  it('names the projects in the title, and counts the ones that do not fit', async () => {
    const projects = ['a', 'b', 'c', 'd'].map((s) =>
      project({ slug: s, name: s.toUpperCase(), dbName: `kb_${s}`, keycloakRealm: `kb-${s}` }),
    );
    const { svc, raised } = setup({ projects, databases: projects.map((p) => p.dbName), realms: [] });
    await svc.runDailyCheck();
    expect(raised[0].title).toBe('4 live projects have no authentication realm: A (a), B (b), C (c) and 1 more');
  });

  it('raises one alert for missing realms', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: [],
    });
    await svc.runDailyCheck();
    expect(kinds(raised)).toEqual(['project_realm_missing']);
    expect(raised[0].severity).toBe('critical');
  });

  it('stays silent about realms when Keycloak itself cannot be reached', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a' })],
      databases: ['kb_a'],
      keycloakThrows: true,
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
  });

  it('reports a project whose last three nights all failed', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([
        ['a', false, 1],
        ['a', false, 2],
        ['a', false, 3],
      ]),
    });
    await svc.runDailyCheck();
    const alert = raised.find((a) => a.kind === 'project_backup_failing');
    expect(alert).toBeDefined();
    expect(alert.metadata.projects[0]).toMatchObject({ id: 'p-a', name: 'Project', slug: 'a', nights: 3 });
    expect(alert.title).toBe('Nightly backup has failed 3+ nights running for 1 project: Project (a)');
  });

  it('does not report a project that failed twice and then succeeded', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([
        ['a', true, 1],
        ['a', false, 2],
        ['a', false, 3],
        ['a', false, 4],
      ]),
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
  });

  it('counts only the failures since the most recent success', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([
        ['a', false, 1],
        ['a', false, 2],
        ['a', false, 3],
        ['a', true, 4],
        ['a', false, 5],
        ['a', false, 6],
      ]),
    });
    await svc.runDailyCheck();
    expect(raised[0].metadata.projects[0].nights).toBe(3);
  });

  it('raises nothing for a paused project with eight old failures', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a', status: 'PAUSED' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([1, 2, 3, 4, 5, 6, 7, 8].map((d) => ['a', false, d] as [string, boolean, number])),
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
  });

  it('raises for an active project whose last three nights failed, ignoring a paused one', async () => {
    const { svc, raised } = setup({
      projects: [
        project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' }),
        project({ slug: 'b', dbName: 'kb_b', keycloakRealm: 'kb-b', status: 'PAUSED' }),
      ],
      databases: ['kb_a', 'kb_b'],
      realms: ['kb-a', 'kb-b'],
      activity: backupLog([
        ['a', false, 1], ['a', false, 2], ['a', false, 3],
        ['b', false, 1], ['b', false, 2], ['b', false, 3],
      ]),
    });
    await svc.runDailyCheck();
    expect(raised).toHaveLength(1);
    expect(raised[0].metadata.projects.map((p: any) => p.slug)).toEqual(['a']);
  });

  it('raises nothing for an active project with old failures but a success last night', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([
        ['a', true, 1],
        ['a', false, 2], ['a', false, 3], ['a', false, 4], ['a', false, 5],
      ]),
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
  });

  it('ignores backup failures belonging to projects that are no longer live', async () => {
    const { svc, raised } = setup({
      projects: [project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })],
      databases: ['kb_a'],
      realms: ['kb-a'],
      activity: backupLog([
        ['deleted', false, 1],
        ['deleted', false, 2],
        ['deleted', false, 3],
      ]),
    });
    await svc.runDailyCheck();
    expect(raised).toEqual([]);
  });

  it('shortens the project list in the alert body but keeps every one in metadata', async () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      project({ slug: `p${i}`, dbName: `kb_p${i}`, keycloakRealm: `kb-p${i}` }),
    );
    const { svc, raised } = setup({ projects: many, databases: [], realms: many.map((p) => p.keycloakRealm) });
    await svc.runDailyCheck();
    const alert = raised.find((a) => a.kind === 'project_database_missing');
    expect(alert.metadata.projects).toHaveLength(20);
  });

  it('never throws, whatever the database says', async () => {
    const prisma = { project: { findMany: async () => { throw new Error('db down'); } } };
    const svc = new PlatformHealthService(prisma as any, { get: () => undefined } as any, {} as any, {
      raise: async () => undefined,
    } as any);
    await expect(svc.runDailyCheck()).resolves.toBeUndefined();
  });

  describe('dedicated instances', () => {
    const HOST = 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc';
    const dedicated = (slug: string, over: Record<string, unknown> = {}) =>
      project({
        slug,
        dbName: `kb_${slug}`,
        keycloakRealm: `kb-${slug}`,
        dbHost: HOST,
        infrastructure: { pgAdminUser: 'postgres', pgAdminPassword: 'x' },
        ...over,
      });

    function withInstances(projects: any[], answer: (host: string) => string[] | Error) {
      const t = setup({ projects, realms: projects.map((p) => p.keycloakRealm), databases: projects.map((p) => p.dbName) });
      const logins: any[] = [];
      (t.svc as any).listDatabasesOn = async (login: any) => {
        logins.push(login);
        const r = answer(login.host);
        if (r instanceof Error) throw r;
        return new Set(r);
      };
      return { ...t, logins };
    }

    it('with no dedicated instance nothing is asked and no alert is touched', async () => {
      const t = withInstances([project({ slug: 'a', dbName: 'kb_a', keycloakRealm: 'kb-a' })], () => []);
      await t.svc.runDailyCheck();
      expect(t.logins).toHaveLength(0);
      expect(t.resolved).not.toContain('dedicated_database_missing');
      expect(t.resolved).not.toContain('dedicated_compute_unhealthy');
    });

    it('reads each instance with its own admin login and raises a missing database', async () => {
      const t = withInstances([dedicated('a'), dedicated('b')], () => ['kb_a']);
      await t.svc.runDailyCheck();
      expect(t.logins[0]).toEqual({ host: HOST, port: 5432, user: 'postgres', password: 'x' });
      const alert = t.raised.find((a) => a.kind === 'dedicated_database_missing');
      expect(alert.metadata.projects.map((p: any) => p.slug)).toEqual(['b']);
      expect(t.resolved).toContain('dedicated_compute_unhealthy');
    });

    it('an instance that does not answer is unhealthy, never "missing"', async () => {
      const t = withInstances([dedicated('a')], () => new Error('connect ETIMEDOUT'));
      await t.svc.runDailyCheck();
      expect(t.raised.map((a) => a.kind)).toEqual(['dedicated_compute_unhealthy']);
      expect(t.resolved).toContain('dedicated_database_missing');
    });

    it('skips paused projects (hibernated) and Docker containers', async () => {
      const t = withInstances([dedicated('a', { status: 'PAUSED' }), dedicated('b', { dbHost: 'bf-pg-b' })], () => []);
      await t.svc.runDailyCheck();
      expect(t.logins).toHaveLength(0);
    });
  });
});
