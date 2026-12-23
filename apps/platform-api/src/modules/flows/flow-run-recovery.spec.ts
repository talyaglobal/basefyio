import { FlowExecuteProcessor } from './flow-execute.processor';
import { FlowsService } from './flows.service';
import { storable } from '../../common/pg/storable';
import { signWebhook } from './flow-webhook-signature';

const flowRow = (over: Record<string, unknown> = {}) => ({
  id: 'f1',
  projectId: 'p1',
  name: 'f',
  enabled: true,
  webhookSecret: 's3cret',
  trigger: { type: 'webhook' },
  actions: [{ type: 'log', message: '{{input.text}}' }],
  ...over,
});

/** A project, one flow and its runs in memory. */
function build(over: { flow?: Record<string, unknown>; queueFails?: boolean } = {}) {
  const flow: any = flowRow(over.flow);
  const runs = new Map<string, any>();
  const matches = (row: any, where: any) => row.id === where.id && (!where.status || (where.status.in ?? [where.status]).includes(row.status));
  const prisma: any = {
    project: { findUnique: jest.fn(async () => ({ status: 'ACTIVE' })) },
    flow: {
      findUnique: jest.fn(async () => flow),
      updateMany: jest.fn(async ({ data }: any) => (Object.assign(flow, data), { count: 1 })),
    },
    flowRun: {
      create: jest.fn(async ({ data }: any) => {
        const run = { id: `r${runs.size + 1}`, startedAt: null, ...data };
        runs.set(run.id, run);
        return run;
      }),
      findUnique: jest.fn(async ({ where }: any) => (runs.has(where.id) ? { ...runs.get(where.id), flow } : null)),
      update: jest.fn(async ({ where, data }: any) => Object.assign(runs.get(where.id), data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        for (const r of runs.values()) if (matches(r, where)) Object.assign(r, data);
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        for (const r of [...runs.values()]) if (matches(r, where)) runs.delete(r.id);
      }),
    },
  };
  const state = { queueFails: !!over.queueFails };
  const queue: any = {
    add: jest.fn(async () => {
      if (state.queueFails) throw new Error('Connection is closed.');
    }),
  };
  const keys = new Set<string>();
  const client = {
    set: jest.fn(async (k: string) => (keys.has(k) ? null : (keys.add(k), 'OK'))),
    del: jest.fn(async (k: string) => Number(keys.delete(k))),
  };
  const svc = new FlowsService(prisma, queue, {} as any, { assertCan: jest.fn() } as any, { getDurableClient: () => client } as any);
  return { svc, prisma, runs, flow, state, queue };
}

describe('values a run stores', () => {
  it('replaces what a jsonb column refuses and keeps everything else', () => {
    const cut = 'ok 😀'.slice(0, 4);
    expect(storable({ a: 'PNG\u0000\u0001', b: [cut, '😀 ğ'], 'k\u0000': 1, n: null, d: 0.5 })).toEqual({
      a: 'PNG\ufffd\u0001',
      b: ['ok \ufffd', '😀 ğ'],
      'k\ufffd': 1,
      n: null,
      d: 0.5,
    });
  });

  it('a step that answers binary data ends the run instead of leaving it running', async () => {
    const { svc, runs } = build();
    runs.set('r1', { id: 'r1', projectId: 'p1', status: 'queued', input: { text: 'a\u0000b' }, startedAt: null });
    await svc.execute('r1');
    expect(runs.get('r1')).toMatchObject({ status: 'success', result: [expect.objectContaining({ detail: 'a\ufffdb' })] });
  });
});

describe('a run that cannot be queued', () => {
  const body = Buffer.from('{"text":"x"}');

  it('leaves no record, and the sender may deliver the same signed webhook again', async () => {
    const { svc, runs, state } = build({ queueFails: true });
    const timestamped = signWebhook('s3cret', body);
    await expect(svc.triggerViaWebhook('f1', body, { timestamped }, { text: 'x' })).rejects.toThrow('Connection is closed.');
    expect(runs.size).toBe(0);

    state.queueFails = false;
    await expect(svc.triggerViaWebhook('f1', body, { timestamped }, { text: 'x' })).resolves.toMatchObject({ status: 'queued' });
    await expect(svc.triggerViaWebhook('f1', body, { timestamped }, { text: 'x' })).rejects.toThrow('replay');
  });

  it('a scheduled slot stays due', async () => {
    const due = new Date(Date.now() - 60_000);
    const { svc, runs, flow } = build({ queueFails: true, flow: { trigger: { type: 'schedule', cron: '0 0 * * *' }, nextRunAt: due } });
    await expect(svc.triggerScheduled({ id: 'f1', projectId: 'p1', nextRunAt: due }, '0 0 * * *')).rejects.toThrow('Connection is closed.');
    expect(flow.nextRunAt).toEqual(due);
    expect(runs.size).toBe(0);
  });
});

describe('a run whose worker was lost', () => {
  const failed = (svc: FlowsService) => new FlowExecuteProcessor(svc).onFailed({ data: { flowRunId: 'r1' }, attemptsMade: 1 } as any, new Error('job stalled'));

  it('is recorded as failed', async () => {
    const { svc, runs } = build();
    runs.set('r1', { id: 'r1', status: 'running' });
    await failed(svc);
    expect(runs.get('r1')).toMatchObject({ status: 'failed', error: 'The run was interrupted: job stalled' });
  });

  it('keeps the error a run recorded itself', async () => {
    const { svc, runs } = build();
    runs.set('r1', { id: 'r1', status: 'failed', error: 'action 1 (http.request) was answered with HTTP 500' });
    await failed(svc);
    expect(runs.get('r1').error).toBe('action 1 (http.request) was answered with HTTP 500');
  });

  it('does not send the steps of a finished run again', async () => {
    const { svc, runs, prisma } = build();
    runs.set('r1', { id: 'r1', projectId: 'p1', status: 'success' });
    await svc.execute('r1', 2);
    expect(prisma.flowRun.update).not.toHaveBeenCalled();
  });
});

describe('cron expressions', () => {
  const validate = (cron: string) => (build().svc as any).validate({ name: 'f', trigger: { type: 'schedule', cron }, actions: [{ type: 'log', message: 'x' }] });

  it.each(['5', '* *', '0 9 * *'])('refuses %p, which has fewer than five fields', async (cron) => {
    await expect(validate(cron)).rejects.toThrow('five fields');
  });

  it.each(['0 9 * * 1-5', '@daily', '*/15  * * * *'])('accepts %p', async (cron) => {
    await expect(validate(cron)).resolves.toBeUndefined();
  });
});
