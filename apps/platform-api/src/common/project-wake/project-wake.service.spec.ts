import { QuotaService } from '../../modules/billing/quota.service';
import { bellMessage } from '../../modules/notifications/bell-message';
import { activityCodes } from '../text-codes/text-codes';
import { ProjectWakeService } from './project-wake.service';

/**
 * Projects in memory, answering a tick later like a database, so requests that arrive together really
 * interleave. A transaction holds the advisory lock it took until it ends.
 */
function world(rows: Array<Record<string, any>>, opts: { max?: number | null; account?: string; subscription?: Record<string, unknown>; settings?: string[] } = {}) {
  const db = new Map(
    rows.map((r) => [r.id, { name: r.id, teamId: 't1', status: 'ACTIVE', deactivatedAt: null, parentProjectId: null, keycloakRealm: `bf-${r.id}`, ...r } as any]),
  );
  const tick = () => new Promise((r) => setImmediate(r));
  const matches = (row: any, where: any) =>
    (where.id === undefined || (typeof where.id === 'string' ? row.id === where.id : row.id !== where.id.not)) &&
    (where.teamId === undefined || row.teamId === where.teamId) &&
    (typeof where.status === 'string' ? row.status === where.status : where.status?.in ? where.status.in.includes(row.status) : where.status?.notIn ? !where.status.notIn.includes(row.status) : true) &&
    (where.deactivatedAt !== null || row.deactivatedAt === null) &&
    (where.NOT === undefined || !(row.status === 'PAUSED' && row.deactivatedAt !== null)) &&
    (where.parentProjectId !== null || row.parentProjectId === null);
  const project = {
    findUnique: jest.fn(async ({ where }: any) => {
      await tick();
      const row = db.get(where.id);
      return row ? { ...row, team: { accountStatus: opts.account ?? 'ACTIVE' } } : null;
    }),
    count: jest.fn(async ({ where }: any) => {
      await tick();
      return [...db.values()].filter((r) => matches(r, where)).length;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      await tick();
      const hit = [...db.values()].filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
  };
  const subscription = { findUnique: jest.fn(async () => ({ plan: { maxProjects: opts.max === undefined ? 2 : opts.max, displayName: 'Free' }, ...opts.subscription })) };
  const systemSetting = {
    findMany: jest.fn(async ({ where }: any) => (opts.settings ?? []).filter((key) => where.key.in.includes(key)).map((key) => ({ key }))),
  };
  const locks = new Map<string, Promise<void>>();
  const prisma: any = {
    project,
    subscription,
    systemSetting,
    projectUsage: { updateMany: jest.fn(async () => ({ count: 1 })) },
    projectActivityLog: { create: jest.fn() },
    teamMember: { findMany: jest.fn(async () => [{ userId: 'owner' }, { userId: 'dev' }]) },
    $transaction: jest.fn(async (run: (tx: any) => Promise<unknown>) => {
      const held: Array<() => void> = [];
      const tx = {
        project,
        subscription,
        $executeRaw: async (_sql: TemplateStringsArray, key: string) => {
          while (locks.has(key)) await locks.get(key);
          let free!: () => void;
          locks.set(key, new Promise<void>((r) => (free = r)));
          held.push(() => (locks.delete(key), free()));
          return 1;
        },
      };
      try {
        return await run(tx);
      } finally {
        held.forEach((release) => release());
      }
    }),
  };
  const realms = new Map([...db.values()].map((r) => [r.keycloakRealm, r.status === 'ACTIVE' ? 'enabled' : 'disabled']));
  const keycloak = {
    getRealmState: jest.fn(async (r: string) => (realms.get(r) ?? 'missing') as any),
    enableRealm: jest.fn(async (r: string) => void realms.set(r, 'enabled')),
    disableRealm: jest.fn(async (r: string) => void realms.set(r, 'disabled')),
  };
  const usage = { recalculateTeamUsage: jest.fn(async () => undefined), getTeamUsage: jest.fn(async () => null) };
  const pgbouncer = { regenerateConfig: jest.fn(async () => undefined) };
  const s3Keys = { syncProjectPolicy: jest.fn(async () => undefined) };
  const activity = { append: jest.fn(async () => undefined) };
  const realtime = { publish: jest.fn(async () => undefined) };
  const keyCache = { invalidateProject: jest.fn() };
  /** Another call is another replica: it shares the database and nothing else. */
  const replica = () =>
    new ProjectWakeService(prisma, undefined, {
      keycloak, usage, pgbouncer, s3Keys, activity, realtime, keyCache, quota: new QuotaService(prisma, usage as any),
    } as any);
  return { db, prisma, realms, keycloak, usage, pgbouncer, s3Keys, activity, realtime, keyCache, replica, wake: replica() };
}
/** What follows an opening runs beside the request. */
const settled = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const HELD = { status: 'PAUSED', deactivatedAt: new Date('2026-12-20') };
const closed = (reason: string) => ({ status: 423, response: { code: 'project_deactivated', details: { reason } } });

describe('a project a team member deactivated opens for a request', () => {
  it('comes back whole, with everything an activation from the dashboard restores', async () => {
    const w = world([{ id: 'shop', ...HELD }, { id: 'other' }]);
    await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('open');
    expect(w.db.get('shop')).toMatchObject({ status: 'ACTIVE', deactivatedAt: null, pausedAt: null });
    expect(w.realms.get('bf-shop')).toBe('enabled');
    await settled();
    expect(w.prisma.projectUsage.updateMany).toHaveBeenCalledWith({ where: { projectId: 'shop' }, data: { lastRequestAt: expect.any(Date) } });
    expect(w.usage.recalculateTeamUsage).toHaveBeenCalledWith('t1');
    expect(w.pgbouncer.regenerateConfig).toHaveBeenCalledTimes(1);
    expect(w.s3Keys.syncProjectPolicy).toHaveBeenCalledWith('shop');
    expect(w.keyCache.invalidateProject).toHaveBeenCalledWith('shop');
  });

  it('tells the organization: an activity line, open dashboards, and the bell with the slots in use', async () => {
    const w = world([{ id: 'shop', ...HELD }, { id: 'other' }]);
    await w.wake.ensureOpen(w.db.get('shop'), 'file');
    await settled();
    const line = (w.activity.append.mock.calls as any)[0];
    expect(line).toEqual(['shop', { kind: 'project.updated', title: 'Project activated by a request', detail: expect.stringMatching(/2 of 2 projects\.$/) }]);
    expect(activityCodes(line[1])).toMatchObject({
      titleCode: { code: 'ACTIVITY_PROJECT_ACTIVATED_BY_REQUEST' },
      detailCode: { code: 'ACTIVITY_REOPENED_BY_REQUEST_SLOTS', params: { used: 2, max: 2 } },
    });
    const event = (w.realtime.publish.mock.calls as any)[0][0];
    expect(event).toMatchObject({ entityType: 'project', action: 'updated', entityId: 'shop', teamId: 't1', userIds: ['owner', 'dev'], payload: { status: 'ACTIVE' } });
    expect(bellMessage(event)).toMatchObject({ kind: 'PROJECT_OPENED_BY_REQUEST', params: { name: 'shop', used: 2, max: 2 } });
    // The pages this event refreshes read the count, so it is made first.
    expect(w.usage.recalculateTeamUsage.mock.invocationCallOrder[0]).toBeLessThan(w.realtime.publish.mock.invocationCallOrder[0]);
  });

  it('a burst opens, counts and announces it once', async () => {
    const w = world([{ id: 'shop', ...HELD }]);
    const stale = { ...w.db.get('shop') };
    const out = await Promise.all(Array.from({ length: 50 }, () => w.wake.ensureOpen({ ...stale }, 'key')));
    expect(new Set(out)).toEqual(new Set(['open']));
    // One opening for the fifty: the plan was asked and sign-in opened once.
    expect(w.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(w.keycloak.enableRealm).toHaveBeenCalledTimes(1);
    // Key rows read before the opening may live on for seconds.
    await w.wake.ensureOpen({ ...stale }, 'key');
    await settled();
    expect(w.usage.recalculateTeamUsage).toHaveBeenCalledTimes(1);
    expect(w.activity.append).toHaveBeenCalledTimes(1);
    expect(w.realtime.publish).toHaveBeenCalledTimes(1);
  });

  it('a burst over several replicas does too', async () => {
    const w = world([{ id: 'shop', ...HELD }]);
    const stale = { ...w.db.get('shop') };
    const out = await Promise.all([1, 2, 3, 4].map(() => w.replica().ensureOpen({ ...stale }, 'key')));
    expect(out).toEqual(['open', 'open', 'open', 'open']);
    await settled();
    expect(w.usage.recalculateTeamUsage).toHaveBeenCalledTimes(1);
    expect(w.activity.append).toHaveBeenCalledTimes(1);
    expect(w.realms.get('bf-shop')).toBe('enabled');
  });

  it('a preview branch takes no slot, so a full plan does not keep it closed', async () => {
    const w = world([{ id: 'a' }, { id: 'b' }, { id: 'preview', parentProjectId: 'a', ...HELD }]);
    await expect(w.wake.ensureOpen(w.db.get('preview'), 'key')).resolves.toBe('open');
    await settled();
    expect(activityCodes((w.activity.append.mock.calls as any)[0][1]).detailCode?.code).toBe('ACTIVITY_REOPENED_BY_REQUEST');
  });

  it('a count that fails is made again and never fails the request', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const w = world([{ id: 'shop', ...HELD }]);
      w.usage.recalculateTeamUsage.mockRejectedValueOnce(new Error('redis away'));
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('open');
      await settled();
      expect(w.realtime.publish).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(w.usage.recalculateTeamUsage).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(w.usage.recalculateTeamUsage).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('deactivated again and requested again in the same month: one line and one count each time', async () => {
    const w = world([{ id: 'shop', ...HELD }]);
    await w.wake.ensureOpen(w.db.get('shop'), 'key');
    Object.assign(w.db.get('shop'), HELD);
    w.realms.set('bf-shop', 'disabled');
    await w.wake.ensureOpen(w.db.get('shop'), 'key');
    await settled();
    expect(w.db.get('shop').status).toBe('ACTIVE');
    expect(w.usage.recalculateTeamUsage).toHaveBeenCalledTimes(2);
    expect(w.activity.append).toHaveBeenCalledTimes(2);
  });
});

describe('a project that stays closed', () => {
  it('the plan is full: 423 with the reason, and nothing changes', async () => {
    const w = world([{ id: 'a' }, { id: 'b' }, { id: 'shop', ...HELD }]);
    await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(closed('plan_limit'));
    expect(w.db.get('shop').status).toBe('PAUSED');
    expect(w.keycloak.enableRealm).not.toHaveBeenCalled();
    await settled();
    expect(w.usage.recalculateTeamUsage).not.toHaveBeenCalled();
    expect(w.activity.append).not.toHaveBeenCalled();
  });

  it('steady traffic asks the plan once per half minute, not once per request, and a freed slot opens it', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const w = world([{ id: 'a' }, { id: 'b' }, { id: 'shop', ...HELD }]);
      for (let i = 0; i < 200; i++) await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject({ status: 423 });
      expect(w.prisma.project.count).toHaveBeenCalledTimes(1);
      Object.assign(w.db.get('b'), HELD);
      await jest.advanceTimersByTimeAsync(30_001);
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('open');
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['one replica', 'two replicas'])('two projects that open at once cannot share the last slot (%s)', async (how) => {
    const w = world([{ id: 'a' }, { id: 'shop', ...HELD }, { id: 'blog', ...HELD }]);
    const second = how === 'one replica' ? w.wake : w.replica();
    const out = await Promise.allSettled([w.wake.ensureOpen(w.db.get('shop'), 'key'), second.ensureOpen(w.db.get('blog'), 'key')]);
    expect(out.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect([...w.db.values()].filter((p) => p.status === 'ACTIVE')).toHaveLength(2);
    // The one that lost has its sign-in closed again.
    const loser = [...w.db.values()].find((p) => p.status === 'PAUSED');
    expect(w.realms.get(loser.keycloakRealm)).toBe('disabled');
  });

  it('a suspended organization: 423 with the reason', async () => {
    const w = world([{ id: 'shop', ...HELD }], { account: 'FROZEN' });
    await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(closed('organization_suspended'));
    expect(w.db.get('shop').status).toBe('PAUSED');
  });

  describe('a move to a smaller plan is scheduled', () => {
    const scheduled = [
      ['to a cheaper paid plan', { settings: ['billing_scheduled_plan:t1'] }],
      ['to Free', { subscription: { cancelAtPeriodEnd: true }, settings: ['billing_scheduled_free:t1'] }],
      ['at the payment provider', { subscription: { cancelAtPeriodEnd: true, stripeSubscriptionId: 'sub_1' } }],
    ] as const;

    it.each(scheduled)('%s: a request does not open it, although the plan has a free slot', async (_, opts) => {
      const w = world([{ id: 'shop', ...HELD }], { ...opts, settings: [...((opts as any).settings ?? [])] });
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(closed('downgrade_scheduled'));
      expect(w.db.get('shop').status).toBe('PAUSED');
      expect(w.keycloak.enableRealm).not.toHaveBeenCalled();
      // A person still can.
      await expect(w.wake.open(w.db.get('shop'))).resolves.toMatchObject({ opened: true });
    });

    it('a sleeping project and a preview branch open as always', async () => {
      const w = world(
        [{ id: 'asleep', status: 'PAUSED' }, { id: 'branch', parentProjectId: 'asleep', ...HELD }],
        { settings: ['billing_scheduled_plan:t1'] },
      );
      await expect(w.wake.ensureOpen(w.db.get('asleep'), 'key')).resolves.toBe('open');
      await expect(w.wake.ensureOpen(w.db.get('branch'), 'key')).resolves.toBe('open');
    });

    it.each([
      ['another organization', { settings: ['billing_scheduled_plan:t2'] }],
      ['a flag nobody scheduled', { subscription: { cancelAtPeriodEnd: true } }],
      ['a marker left after the move was undone', { settings: ['billing_scheduled_free:t1'] }],
    ])('%s does not keep it closed', async (_, opts) => {
      const w = world([{ id: 'shop', ...HELD }], opts);
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('open');
    });
  });

  it('its realm is gone: 423, and it is not rebuilt, because that would replace the keys', async () => {
    const w = world([{ id: 'shop', ...HELD }]);
    w.realms.delete('bf-shop');
    await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(closed('sign_in_missing'));
    expect(w.db.get('shop').status).toBe('PAUSED');
  });

  it('sign-in cannot be reached: 503 with Retry-After, still closed, and tried again after a few seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const w = world([{ id: 'shop', ...HELD }]);
      w.keycloak.getRealmState.mockRejectedValue(new Error('ECONNREFUSED'));
      const notReady = { status: 503, response: { code: 'project_activating', details: { retryAfterSeconds: 5 } } };
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(notReady);
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).rejects.toMatchObject(notReady);
      expect(w.keycloak.getRealmState).toHaveBeenCalledTimes(1);
      expect(w.db.get('shop').status).toBe('PAUSED');
      w.keycloak.getRealmState.mockImplementation(async (r: string) => w.realms.get(r) as any);
      await jest.advanceTimersByTimeAsync(5_001);
      await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('open');
    } finally {
      jest.useRealTimers();
    }
  });

  it('a slow opening answers 503 after five seconds and finishes for the next request', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const w = world([{ id: 'shop', ...HELD }]);
      const stale = { ...w.db.get('shop') };
      w.keycloak.enableRealm.mockImplementationOnce(async (r: string) => {
        await new Promise((done) => setTimeout(done, 8_000));
        w.realms.set(r, 'enabled');
      });
      const first = expect(w.wake.ensureOpen(stale, 'key')).rejects.toMatchObject({ status: 503 });
      await settled(10);
      await jest.advanceTimersByTimeAsync(5_000);
      await first;
      await jest.advanceTimersByTimeAsync(3_000);
      await settled();
      await expect(w.wake.ensureOpen(stale, 'key')).resolves.toBe('open');
      expect(w.db.get('shop').status).toBe('ACTIVE');
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['DELETED', 'DEACTIVATED', 'FAILED', 'PROVISIONING'])('%s is never opened, whatever the caller read before', async (status) => {
    const w = world([{ id: 'shop', status }]);
    await expect(w.wake.ensureOpen({ id: 'shop', ...HELD }, 'key')).resolves.toBe('gone');
    expect(w.db.get('shop').status).toBe(status);
    expect(w.keycloak.enableRealm).not.toHaveBeenCalled();
  });

  it('moved to the trash while it was opening: it stays there, with its sign-in closed', async () => {
    const w = world([{ id: 'shop', ...HELD }]);
    w.keycloak.enableRealm.mockImplementationOnce(async (r: string) => {
      w.realms.set(r, 'enabled');
      w.db.get('shop').status = 'DELETED';
    });
    await expect(w.wake.ensureOpen(w.db.get('shop'), 'key')).resolves.toBe('gone');
    expect(w.db.get('shop').status).toBe('DELETED');
    expect(w.realms.get('bf-shop')).toBe('disabled');
  });
});

describe('a project the idle sweep put to sleep', () => {
  it('kept its slot, so a full plan and a suspended organization do not matter, and nothing is counted or put in the bell', async () => {
    const w = world([{ id: 'a' }, { id: 'b' }, { id: 'c', status: 'PAUSED' }], { account: 'FROZEN' });
    await expect(w.wake.ensureOpen(w.db.get('c'), 'key')).resolves.toBe('open');
    await settled();
    expect(w.realms.get('bf-c')).toBe('enabled');
    expect(w.usage.recalculateTeamUsage).not.toHaveBeenCalled();
    expect((w.activity.append.mock.calls as any)[0][1].detail).toMatch(/long quiet spell/);
    expect(bellMessage((w.realtime.publish.mock.calls as any)[0][0])).toBeNull();
  });

  it('answers although sign-in cannot be reached', async () => {
    const w = world([{ id: 'c', status: 'PAUSED' }]);
    w.keycloak.enableRealm.mockRejectedValue(new Error('down'));
    await expect(w.wake.ensureOpen(w.db.get('c'), 'key')).resolves.toBe('open');
  });

  it('deactivated by a person in between: the plan decides again', async () => {
    const w = world([{ id: 'a' }, { id: 'b' }, { id: 'c', ...HELD }]);
    await expect(w.wake.ensureOpen({ id: 'c', status: 'PAUSED', deactivatedAt: null }, 'key')).rejects.toMatchObject(closed('plan_limit'));
  });
});

it('sign-in closed by a deactivation that was still running is opened again', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    const w = world([{ id: 'shop', ...HELD }]);
    await w.wake.ensureOpen(w.db.get('shop'), 'key');
    await settled();
    w.realms.set('bf-shop', 'disabled'); // a replica of the previous version, a moment late
    await jest.advanceTimersByTimeAsync(3_000);
    await settled();
    expect(w.realms.get('bf-shop')).toBe('enabled');
  } finally {
    jest.useRealTimers();
  }
});
