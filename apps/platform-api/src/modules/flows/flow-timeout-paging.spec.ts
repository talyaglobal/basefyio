import axios from 'axios';
import { FlowsService, normalizeFlowDefinition } from './flows.service';

jest.mock('./flow-url-guard', () => ({
  ...jest.requireActual('./flow-url-guard'),
  assertSafeUrl: jest.fn().mockResolvedValue(undefined),
  resolveSafeUrl: jest.fn().mockResolvedValue({ address: '93.184.216.34', family: 4 }),
}));
jest.mock('axios');

const request = (axios as unknown as { request: jest.Mock }).request;

function build(prisma: any = {}) {
  const projects = { findOne: jest.fn().mockResolvedValue({}) };
  const entitlement = { assertCan: jest.fn() };
  return new FlowsService(prisma, {} as any, projects as any, entitlement as any);
}

const http = (extra: Record<string, unknown> = {}) => ({
  type: 'http.request' as const,
  url: 'https://example.com/hook',
  ...extra,
});

describe('flows: per-action timeout (#165)', () => {
  beforeEach(() => request.mockReset());

  it('keeps timeoutMs on an http.request and drops it from other actions', () => {
    const out = normalizeFlowDefinition({
      name: 'f',
      trigger: { type: 'manual' },
      actions: [http({ timeoutMs: 25000 }), { type: 'log', message: 'x', timeoutMs: 5000 }],
    });
    expect(out.actions[0].timeoutMs).toBe(25000);
    expect(out.actions[1]).toEqual({ type: 'log', message: 'x' });
  });

  it.each([999, 30001, 1.5, '5000', 0, -1])('refuses timeoutMs %p when the flow is saved', async (timeoutMs) => {
    const svc = build({ flow: { create: jest.fn() } });
    await expect(
      svc.create('p1', { name: 'f', trigger: { type: 'manual' }, actions: [http({ timeoutMs }) as any] }, 'u1'),
    ).rejects.toThrow('timeoutMs must be a whole number from 1000 to 30000');
  });

  it('uses the default inactivity timeout without a deadline when none is set', async () => {
    request.mockResolvedValue({ status: 200 });
    await (build() as any).runAction(http(), 'p1');
    expect(request.mock.calls[0][0].timeout).toBe(10_000);
    expect(request.mock.calls[0][0].signal).toBeUndefined();
  });

  it('pins the checked address, skips environment proxies and caps the response size', async () => {
    request.mockResolvedValue({ status: 200 });
    await (build() as any).runAction(http(), 'p1');
    const config = request.mock.calls[0][0];
    expect(config).toMatchObject({ proxy: false, maxRedirects: 0, maxContentLength: 1024 * 1024 });
    const cb = jest.fn();
    config.lookup('example.com', {}, cb);
    expect(cb).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });

  it('bounds the whole call by the own timeout', async () => {
    request.mockResolvedValue({ status: 200 });
    await (build() as any).runAction(http({ timeoutMs: 20_000 }), 'p1');
    expect(request.mock.calls[0][0].timeout).toBe(20_000);
    expect(request.mock.calls[0][0].signal).toBeDefined();
  });

  it('fails a step that was answered with a redirect, which is not followed', async () => {
    request.mockResolvedValue({ status: 302 });
    const r = await (build() as any).runAction(http(), 'p1');
    expect(r).toMatchObject({ ok: false, status: 302, detail: 'redirect not followed; use the final URL' });
  });

  it('keeps the start of the response, without the secret header values it echoes', async () => {
    request.mockResolvedValue({ status: 200, data: `token abcdef123456 ${'x'.repeat(3000)}` });
    const r = await (build() as any).runAction(http({ headers: { Authorization: 'Bearer abcdef123456' } }), 'p1');
    expect(r.responseBody.startsWith('token *** x')).toBe(true);
    expect(r.responseBody).toHaveLength(2000);
  });

  it('says that a step timed out', async () => {
    request.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('canceled')))),
    );
    const r = await (build() as any).runAction(http({ timeoutMs: 1000 }), 'p1');
    expect(r).toMatchObject({ ok: false, detail: 'timed out after 1000 ms' });
  });
});

describe('flows: run history paging (#165)', () => {
  function prisma() {
    return {
      flow: { findFirst: jest.fn().mockResolvedValue({ id: 'f1', actions: [] }) },
      flowRun: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    };
  }

  it('returns the newest 50 by default', async () => {
    const db = prisma();
    await build(db).runs('p1', 'f1', 'u1');
    expect(db.flowRun.findMany).toHaveBeenCalledWith({
      where: { flowId: 'f1', projectId: 'p1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
  });

  it('pages from a run of the same flow', async () => {
    const db = prisma();
    db.flowRun.findFirst.mockResolvedValue({ id: 'r9' });
    await build(db).runs('p1', 'f1', 'u1', { limit: '10', before: 'r9' });
    expect(db.flowRun.findFirst.mock.calls[0][0].where).toEqual({ flowId: 'f1', projectId: 'p1', id: 'r9' });
    expect(db.flowRun.findMany.mock.calls[0][0]).toMatchObject({ take: 10, cursor: { id: 'r9' }, skip: 1 });
  });

  it("refuses another flow's run as the cursor", async () => {
    const db = prisma();
    db.flowRun.findFirst.mockResolvedValue(null);
    await expect(build(db).runs('p1', 'f1', 'u1', { before: 'other' })).rejects.toThrow('not a run of this flow');
    expect(db.flowRun.findMany).not.toHaveBeenCalled();
  });

  it.each(['0', '101', 'abc', '-1', '1.5'])('refuses limit %p', async (limit) => {
    await expect(build(prisma()).runs('p1', 'f1', 'u1', { limit })).rejects.toThrow('"limit" must be between 1 and 100');
  });
});
