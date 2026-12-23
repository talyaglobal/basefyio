import { createHmac } from 'crypto';
import { FlowSchedulerService } from './flow-scheduler.service';
import { FlowsService } from './flows.service';

const NOW_DUE = new Date('2026-01-01T00:00:00Z');

function setup(projects: Record<string, string>, flows: any[]) {
  const prisma: any = {
    project: {
      findUnique: jest.fn(async ({ where }: any) => (projects[where.id] ? { status: projects[where.id] } : null)),
      findMany: jest.fn(async ({ where }: any) =>
        where.id.in.filter((id: string) => projects[id]).map((id: string) => ({ id, status: projects[id] }))),
    },
    flow: {
      findMany: jest.fn(async () => flows.map((f) => ({ ...f }))),
      findUnique: jest.fn(async ({ where }: any) => flows.find((f) => f.id === where.id) ?? null),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const f = flows.find((x) => x.id === where.id && x.nextRunAt?.getTime() === where.nextRunAt?.getTime());
        if (!f) return { count: 0 };
        Object.assign(f, data);
        return { count: 1 };
      }),
    },
    flowRun: {
      create: jest.fn(async ({ data }: any) => ({ id: 'run-1', ...data })),
      findUnique: jest.fn(),
      update: jest.fn(async () => ({})),
    },
  };
  const queue = { add: jest.fn(async () => undefined) };
  const service = new FlowsService(prisma, queue as any, {} as any, { assertCan: jest.fn(async () => undefined) } as any);
  return { prisma, queue, service, scheduler: new FlowSchedulerService(prisma, service) };
}

const scheduled = (id: string, projectId: string) => ({
  id, projectId, name: id, enabled: true, nextRunAt: NOW_DUE, trigger: { type: 'schedule', cron: '*/5 * * * *' }, actions: [],
});

describe('flows of a deleted project', () => {
  it.each([['ACTIVE'], ['PAUSED'], ['DEACTIVATED']])('a due schedule still runs while the project is %s', async (status) => {
    const { queue, scheduler } = setup({ p: status }, [scheduled('f', 'p')]);
    await scheduler.tick();
    expect(queue.add).toHaveBeenCalledTimes(1);
    // A failed run's job is not kept in Redis for ever.
    expect((queue.add.mock.calls as any[])[0][2].removeOnFail).toEqual({ age: 604_800, count: 1000 });
  });

  it('a schedule in the trash does not run, and moves on so that a restored project resumes', async () => {
    const flows = [scheduled('f', 'p')];
    const { queue, scheduler } = setup({ p: 'DELETED' }, flows);
    await scheduler.tick();
    expect(queue.add).not.toHaveBeenCalled();
    expect(flows[0].enabled).toBe(true);
    expect(flows[0].nextRunAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('a schedule whose project is gone does not run and is not picked up again', async () => {
    const flows = [scheduled('f', 'gone')];
    const { queue, scheduler } = setup({}, flows);
    await scheduler.tick();
    expect(queue.add).not.toHaveBeenCalled();
    expect(flows[0].nextRunAt).toBeNull();
  });

  it('two replicas that see the same due slot start it once', async () => {
    const { queue, scheduler } = setup({ p: 'ACTIVE' }, [scheduled('f', 'p')]);
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('a run queued before the deletion fails without running its steps or being retried', async () => {
    const { prisma, service } = setup({ p: 'DELETED' }, []);
    const runAction = jest.spyOn(service as any, 'runAction');
    prisma.flowRun.findUnique.mockResolvedValue({
      id: 'r', projectId: 'p', startedAt: null, input: null, flow: { id: 'f', name: 'f', actions: [{ type: 'log', message: 'x' }] },
    });
    await expect(service.execute('r')).resolves.toBeUndefined();
    expect(runAction).not.toHaveBeenCalled();
    expect(prisma.flowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'failed', error: 'The project was deleted.' }) }),
    );
  });

  it('a signed webhook of a deleted project is answered like an unknown flow', async () => {
    const flow = { ...scheduled('f', 'p'), trigger: { type: 'webhook' }, webhookSecret: 's' };
    const { queue, service } = setup({ p: 'DELETED' }, [flow]);
    const body = Buffer.from('{}');
    const legacy = 'sha256=' + createHmac('sha256', 's').update(body).digest('hex');
    await expect(service.triggerViaWebhook('f', body, { legacy }, {})).rejects.toMatchObject({ status: 404 });
    expect(queue.add).not.toHaveBeenCalled();
  });
});
