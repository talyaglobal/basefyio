import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { RealtimeBindingsController } from './realtime-data.controller';

const user = { sub: 'u1' } as any;

function make(over: { modules?: any; blockedBy?: string | null; entitled?: boolean; taken?: number; max?: number; live?: boolean; local?: any } = {}) {
  const modules = { ...(over.modules ?? {}) };
  const project = { id: 'p1', teamId: 't1', dbName: 'db1', dbHost: 'h', modules, status: 'ACTIVE' };
  const prisma: any = {
    project: {
      findFirst: jest.fn(async () => project),
      count: jest.fn(async () => over.taken ?? 0),
      update: jest.fn(async ({ data }: any) => {
        project.modules = data.modules;
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({})) },
  };
  const gates: any = {
    platformBlockedBy: jest.fn(async () => over.blockedBy ?? null),
    evaluate: jest.fn(async () => ({ available: !over.blockedBy && over.entitled !== false, blockedBy: over.blockedBy ?? (over.entitled === false ? 'plan' : null) })),
    projectSwitchOn: jest.fn(async () => project.modules?.realtime_wal === true),
  };
  const decoder: any = { status: jest.fn(() => (over.local ? [over.local] : [])), maxStreams: () => over.max ?? 4 };
  const pubs: any = {
    requestReconcile: jest.fn(),
    setPreviousValues: jest.fn(async () => undefined),
    previousValuesTables: jest.fn(async () => ['public.orders']),
  };
  const source: any = { apiShouldPublish: jest.fn(async () => !over.live) };
  const entitlement: any = { can: jest.fn(async () => over.entitled !== false) };
  const c = new RealtimeBindingsController(
    { localSubscriberCount: () => 0 } as any,
    prisma,
    undefined,
    undefined,
    undefined,
    undefined,
    gates,
    decoder,
    pubs,
    source,
    entitlement,
    undefined,
  );
  return { c, prisma, pubs, project };
}

describe('realtime bindings: database-log source', () => {
  it('status reports the api source and no capability while the gates are closed', async () => {
    const { c } = make({ blockedBy: 'flag' });
    const s: any = await c.status('p1', user);
    expect(s.database).toMatchObject({ available: false, blockedBy: 'flag', source: 'api', stream: null });
    expect(s.database.limits.eventsPerSecond).toBeGreaterThan(0);
  });

  it('status reports database_log, the stream state and the last gap while a stream is live', async () => {
    const gap = { at: '2026-12-15T10:00:00.000Z', reason: 'restart' };
    const { c } = make({ modules: { realtime_wal: true }, live: true, local: { projectId: 'p1', state: 'live', startedAt: 'x', lastGap: gap } });
    const s: any = await c.status('p1', user);
    expect(s.database).toMatchObject({ available: true, source: 'database_log', stream: { state: 'live', live: true }, lastGap: gap });
  });

  it('status keeps the api source while a requested stream is not live yet', async () => {
    const { c } = make({ modules: { realtime_wal: true } });
    const s: any = await c.status('p1', user);
    expect(s.database).toMatchObject({ source: 'api', requested: 'database_log', stream: { state: 'starting', live: false } });
  });

  it('PUT source rejects an unknown source', async () => {
    const { c } = make();
    await expect(c.setSource('p1', { source: 'x' }, user)).rejects.toThrow(BadRequestException);
  });

  it('PUT source is 403 when the server gates are closed or the plan lacks it', async () => {
    await expect(make({ blockedBy: 'server' }).c.setSource('p1', { source: 'database_log' }, user)).rejects.toThrow(ForbiddenException);
    await expect(make({ entitled: false }).c.setSource('p1', { source: 'database_log' }, user)).rejects.toThrow(ForbiddenException);
  });

  it('PUT source is 409 when every stream is taken', async () => {
    const { c, prisma } = make({ taken: 4, max: 4 });
    await expect(c.setSource('p1', { source: 'database_log' }, user)).rejects.toThrow(ConflictException);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('PUT source switches on, keeping other module flags, and asks for a reconcile', async () => {
    const { c, prisma, pubs } = make({ modules: { other: 1 }, taken: 1 });
    await c.setSource('p1', { source: 'database_log' }, user);
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { modules: { other: 1, realtime_wal: true } } });
    expect(pubs.requestReconcile).toHaveBeenCalledWith('p1');
  });

  it('PUT source back to api always works, even when the gates are now closed', async () => {
    const { c, prisma } = make({ modules: { other: 1, realtime_wal: true }, blockedBy: 'breaker' });
    await c.setSource('p1', { source: 'api' }, user);
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { modules: { other: 1 } } });
  });

  it('previous values: lists tables and sets REPLICA IDENTITY through the publication service', async () => {
    const { c, pubs } = make({ modules: { realtime_wal: true } });
    await expect(c.previousValues('p1', user)).resolves.toEqual({ tables: ['public.orders'] });
    await expect(c.setPreviousValues('p1', { entity: 'orders', enabled: true }, user)).resolves.toEqual({ entity: 'orders', kind: 'table', enabled: true });
    expect(pubs.setPreviousValues).toHaveBeenCalledWith('db1', 'public', 'orders', true);
    await expect(c.setPreviousValues('p1', { entity: 'bad name', enabled: true }, user)).rejects.toThrow(BadRequestException);
    await expect(c.setPreviousValues('p1', { entity: 'orders', enabled: 'yes' as any }, user)).rejects.toThrow(BadRequestException);
  });

  it('previous values is 403 while the capability is not available', async () => {
    const { c } = make({ blockedBy: 'flag' });
    await expect(c.setPreviousValues('p1', { entity: 'orders', enabled: true }, user)).rejects.toThrow(ForbiddenException);
  });

  it('a lock timeout on the table is reported as a conflict', async () => {
    const { c, pubs } = make({ modules: { realtime_wal: true } });
    pubs.setPreviousValues.mockRejectedValueOnce(new Error('canceling statement due to lock timeout'));
    await expect(c.setPreviousValues('p1', { entity: 'orders', enabled: true }, user)).rejects.toThrow(ConflictException);
  });
});
