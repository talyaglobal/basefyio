import { FlowsService } from './flows.service';

function build(existing?: Record<string, unknown>) {
  const flow = {
    create: jest.fn(async ({ data }: any) => ({ id: 'f1', ...data })),
    update: jest.fn(async ({ data }: any) => ({ id: 'f1', ...data })),
  };
  const svc = new FlowsService(
    { flow } as any,
    {} as any,
    { findOne: jest.fn().mockResolvedValue({}) } as any,
    { assertCan: jest.fn() } as any,
  );
  if (existing) jest.spyOn(svc as any, 'getRaw').mockResolvedValue({ actions: [], webhookSecret: null, ...existing });
  return { svc, flow };
}

const base = { name: 'Nightly', trigger: { type: 'schedule', cron: '0 3 * * *' }, actions: [{ type: 'log', message: 'x' }] };

describe('flow definitions sent through the API', () => {
  it('an update without enabled leaves a switched-off flow off and unscheduled', async () => {
    const { svc, flow } = build({ enabled: false });
    await svc.update('p1', 'f1', base as any, 'u1');
    expect(flow.update.mock.calls[0][0].data).toMatchObject({ enabled: false, nextRunAt: null });
  });

  it('an update without enabled keeps a running flow scheduled, and enabled: true switches it on', async () => {
    const on = build({ enabled: true });
    await on.svc.update('p1', 'f1', base as any, 'u1');
    expect(on.flow.update.mock.calls[0][0].data).toMatchObject({ enabled: true, nextRunAt: expect.any(Date) });
    const off = build({ enabled: false });
    await off.svc.update('p1', 'f1', { ...base, enabled: true } as any, 'u1');
    expect(off.flow.update.mock.calls[0][0].data.enabled).toBe(true);
  });

  it('a new flow is on by default', async () => {
    const { svc, flow } = build();
    await svc.create('p1', base as any, 'u1');
    expect(flow.create.mock.calls[0][0].data.enabled).toBe(true);
  });

  it.each([
    ['a number as name', { name: 5 }],
    ['a number as cron', { trigger: { type: 'schedule', cron: 5 } }],
    ['a string as enabled', { enabled: 'no' }],
    ['more than 100 actions', { actions: Array.from({ length: 101 }, () => ({ type: 'log', message: 'x' })) }],
  ])('%s is a 400 and nothing is saved', async (_label, change) => {
    const { svc, flow } = build();
    await expect(svc.create('p1', { ...base, ...change } as any, 'u1')).rejects.toMatchObject({ status: 400 });
    expect(flow.create).not.toHaveBeenCalled();
  });
});
