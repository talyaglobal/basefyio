import { BadRequestException, ConflictException, NotFoundException, BadGatewayException } from '@nestjs/common';
import axios from 'axios';
import { QuickbooksService } from './quickbooks.service';

jest.mock('axios');
const mAxios = axios as jest.Mocked<typeof axios>;

type Log = Record<string, any>;

function matches(row: Log, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not && !(v.not === null && row[k] == null);
    if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
    return row[k] === v;
  });
}

function setup(opts: { connected?: boolean; expired?: boolean; invoice?: any | null } = {}) {
  const logs: Log[] = [];
  let seq = 0;
  const conn = { id: 'singleton', realmId: 'r1', autoCreate: true, companyName: 'Co', environment: 'sandbox' } as any;
  const invoice =
    opts.invoice === undefined
      ? {
          id: 'inv1',
          teamId: 't1',
          amountPaid: 2500,
          currency: 'usd',
          stripeInvoiceId: 'in_1',
          createdAt: new Date('2026-12-01T10:00:00Z'),
          periodStart: null,
          periodEnd: null,
          team: { name: 'Team One' },
          lineItems: [],
        }
      : opts.invoice;
  let connRow: any = opts.connected === false ? null : conn;

  const prisma: any = {
    quickbooksConnection: {
      findUnique: jest.fn(async () => connRow),
      update: jest.fn(async () => connRow),
    },
    invoice: { findUnique: jest.fn(async () => invoice) },
    billingAccount: { findUnique: jest.fn(async () => null) },
    subscription: { findUnique: jest.fn(async () => null) },
    quickbooksSyncLog: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `log${++seq}`, createdAt: new Date(), salesReceiptId: null, error: null, intuitTid: null, ...data };
        logs.push(row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: any) => logs.find((l) => l.id === where.id) ?? null),
      findFirst: jest.fn(async ({ where }: any) => logs.find((l) => matches(l, where)) ?? null),
      findMany: jest.fn(async ({ where }: any) => logs.filter((l) => matches(l, where))),
      count: jest.fn(async ({ where }: any) => logs.filter((l) => matches(l, where)).length),
      aggregate: jest.fn(async ({ where }: any) => ({
        _sum: { amountCents: logs.filter((l) => matches(l, where)).reduce((s, l) => s + (l.amountCents || 0), 0) },
      })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = logs.filter((l) => matches(l, where));
        hit.forEach((l) => Object.assign(l, data));
        return { count: hit.length };
      }),
    },
  };

  const locks = new Map<string, string>();
  const redis: any = {
    tryLock: jest.fn(async (k: string, t: string) => {
      if (locks.has(k)) return false;
      locks.set(k, t);
      return true;
    }),
    releaseLock: jest.fn(async (k: string, t: string) => {
      if (locks.get(k) === t) locks.delete(k);
    }),
  };
  const config: any = { get: () => undefined };

  // QuickBooks API fake
  const state = { receipts: [] as any[], postDelayMs: 0, queryFails: false };
  mAxios.post.mockReset();
  mAxios.get.mockReset();
  mAxios.post.mockImplementation((async (url: string, body: any) => {
    if (url.includes('/oauth2/')) throw Object.assign(new Error('Request failed'), { response: { data: { error: 'invalid_grant' }, headers: { intuit_tid: 'tid-refresh' } } });
    if (url.includes('/salesreceipt')) {
      if (state.postDelayMs) await new Promise((r) => setTimeout(r, state.postDelayMs));
      const id = String(100 + state.receipts.length);
      state.receipts.push({ Id: id, PrivateNote: body.PrivateNote });
      return { data: { SalesReceipt: { Id: id } }, headers: { intuit_tid: `tid-${id}` } };
    }
    if (url.includes('/customer')) return { data: { Customer: { Id: 'c1' } }, headers: {} };
    if (url.includes('/item')) return { data: { Item: { Id: 'i1' } }, headers: {} };
    throw new Error(`unexpected POST ${url}`);
  }) as any);
  mAxios.get.mockImplementation((async (url: string) => {
    const q = decodeURIComponent(url.split('query=')[1] || '');
    if (state.queryFails && q.includes('FROM SalesReceipt')) throw Object.assign(new Error('boom'), { response: { status: 500, headers: { intuit_tid: 'tid-q' } } });
    if (q.includes('FROM SalesReceipt')) return { data: { QueryResponse: { SalesReceipt: state.receipts } } };
    if (q.includes('FROM Customer')) return { data: { QueryResponse: { Customer: [{ Id: 'c1' }] } } };
    if (q.includes('FROM Item')) return { data: { QueryResponse: { Item: [{ Id: 'i1' }] } } };
    return { data: { QueryResponse: {} } };
  }) as any);

  const svc = new QuickbooksService(prisma, config, redis);
  const fresh = () => ({ accessToken: (svc as any).encrypt('at'), refreshToken: (svc as any).encrypt('rt'), expiresAt: new Date(Date.now() + 3600_000) });
  const stale = () => ({ ...fresh(), expiresAt: new Date(Date.now() - 1000) });
  if (connRow) Object.assign(connRow, opts.expired ? stale() : fresh());

  return { svc, prisma, redis, logs, state, setConn: (c: any) => (connRow = c) };
}

const postsTo = (frag: string) => mAxios.post.mock.calls.filter((c) => String(c[0]).includes(frag));

describe('QuickbooksService sync logging', () => {
  beforeAll(() => {
    process.env.QB_ENCRYPTION_KEY = 'unit-test-key-1234567890';
  });

  it('records a created receipt as success with its id', async () => {
    const t = setup();
    await t.svc.recordSale('inv1');
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatchObject({ status: 'success', salesReceiptId: '100', intuitTid: 'tid-100' });
  });

  it('logs a failed row (not success) when the token refresh fails, and does not throw', async () => {
    const t = setup({ expired: true });
    await expect(t.svc.recordSale('inv1')).resolves.toBeUndefined();
    expect(t.logs[0].status).toBe('failed');
    expect(t.logs[0].error).toMatch(/token refresh failed/i);
    expect(t.logs[0].error).toMatch(/invalid_grant/);
    expect(t.logs[0].intuitTid).toBe('tid-refresh');
    expect(postsTo('/salesreceipt')).toHaveLength(0);
  });

  it('logs "QuickBooks not connected" when the connection vanishes mid-flight', async () => {
    const t = setup();
    let calls = 0;
    t.prisma.quickbooksConnection.findUnique.mockImplementation(async () => (++calls === 1 ? { autoCreate: true } : null));
    await t.svc.recordSale('inv1');
    expect(t.logs[0]).toMatchObject({ status: 'failed', error: 'QuickBooks not connected' });
  });

  it('logs "Invoice not found" when the invoice disappears', async () => {
    const t = setup();
    let calls = 0;
    const inv = { teamId: 't1', amountPaid: 2500, currency: 'usd' };
    t.prisma.invoice.findUnique.mockImplementation(async () => (++calls === 1 ? inv : null));
    await t.svc.recordSale('inv1');
    expect(t.logs[0]).toMatchObject({ status: 'failed', error: 'Invoice not found' });
  });

  it('never leaves a success row without a receipt id', async () => {
    const t = setup();
    mAxios.post.mockImplementation((async (url: string) => {
      if (url.includes('/salesreceipt')) return { data: {}, headers: {} };
      return { data: { Customer: { Id: 'c1' }, Item: { Id: 'i1' } }, headers: {} };
    }) as any);
    await t.svc.recordSale('inv1');
    expect(t.logs[0].status).toBe('failed');
    expect(t.logs[0].salesReceiptId).toBeNull();
  });
});

describe('QuickbooksService.retryFailedSync', () => {
  beforeAll(() => {
    process.env.QB_ENCRYPTION_KEY = 'unit-test-key-1234567890';
  });

  async function withFailedRow(t: ReturnType<typeof setup>) {
    t.logs.push({ id: 'f1', invoiceId: 'inv1', teamId: 't1', amountCents: 2500, currency: 'usd', status: 'failed', error: 'x', salesReceiptId: null, intuitTid: null, createdAt: new Date() });
  }

  it('retry twice -> exactly one receipt; second call is a no-op', async () => {
    const t = setup();
    await withFailedRow(t);
    const first = await t.svc.retryFailedSync('f1');
    expect(first).toMatchObject({ outcome: 'created', salesReceiptId: '100' });
    expect(t.logs[0]).toMatchObject({ status: 'success', salesReceiptId: '100', error: null });
    const second = await t.svc.retryFailedSync('f1');
    expect(second.outcome).toBe('already_synced');
    expect(postsTo('/salesreceipt')).toHaveLength(1);
    expect(t.state.receipts).toHaveLength(1);
  });

  it('concurrent double click -> one receipt, the other call gets 409', async () => {
    const t = setup();
    t.state.postDelayMs = 30;
    await withFailedRow(t);
    const results = await Promise.allSettled([t.svc.retryFailedSync('f1'), t.svc.retryFailedSync('f1')]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0].reason).toBeInstanceOf(ConflictException);
    expect(t.state.receipts).toHaveLength(1);
    expect(postsTo('/salesreceipt')).toHaveLength(1);
  });

  it('two failed rows for the same invoice: retrying the second after the first succeeded creates nothing', async () => {
    const t = setup();
    await withFailedRow(t);
    t.logs.push({ id: 'f2', invoiceId: 'inv1', status: 'failed', salesReceiptId: null, amountCents: 2500, currency: 'usd', createdAt: new Date() });
    await t.svc.retryFailedSync('f1');
    const r = await t.svc.retryFailedSync('f2');
    expect(r.outcome).toBe('already_synced');
    expect(postsTo('/salesreceipt')).toHaveLength(1);
  });

  it('retry after success is a no-op', async () => {
    const t = setup();
    t.logs.push({ id: 's1', invoiceId: 'inv1', status: 'success', salesReceiptId: '55', amountCents: 2500, currency: 'usd', createdAt: new Date() });
    const r = await t.svc.retryFailedSync('s1');
    expect(r).toMatchObject({ outcome: 'already_synced', salesReceiptId: '55' });
    expect(postsTo('/salesreceipt')).toHaveLength(0);
  });

  it('retry of a non-failed row is a 4xx and unknown id is 404', async () => {
    const t = setup();
    t.logs.push({ id: 'd1', invoiceId: 'inv1', status: 'deleted', salesReceiptId: '9', createdAt: new Date() });
    t.logs.push({ id: 'x1', invoiceId: 'inv1', status: 'success', salesReceiptId: null, createdAt: new Date() });
    await expect(t.svc.retryFailedSync('d1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(t.svc.retryFailedSync('x1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(t.svc.retryFailedSync('nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(postsTo('/salesreceipt')).toHaveLength(0);
  });

  it('adopts a receipt that already exists in QuickBooks for the invoice instead of creating another', async () => {
    const t = setup();
    await withFailedRow(t);
    t.state.receipts.push({ Id: '77', PrivateNote: 'basefyio invoice in_1' });
    const r = await t.svc.retryFailedSync('f1');
    expect(r).toMatchObject({ outcome: 'already_synced', salesReceiptId: '77' });
    expect(t.logs[0]).toMatchObject({ status: 'success', salesReceiptId: '77' });
    expect(postsTo('/salesreceipt')).toHaveLength(0);
  });

  it('fails closed when the duplicate lookup fails: nothing is created, row stays failed', async () => {
    const t = setup();
    await withFailedRow(t);
    t.state.queryFails = true;
    await expect(t.svc.retryFailedSync('f1')).rejects.toBeInstanceOf(BadGatewayException);
    expect(postsTo('/salesreceipt')).toHaveLength(0);
    expect(t.logs[0].status).toBe('failed');
    expect(t.logs[0].error).toMatch(/nothing was created/);
    expect(t.logs[0].intuitTid).toBe('tid-q');
  });

  it('keeps the row failed with the new reason when the token refresh fails', async () => {
    const t = setup({ expired: true });
    await withFailedRow(t);
    await expect(t.svc.retryFailedSync('f1')).rejects.toBeInstanceOf(BadGatewayException);
    expect(t.logs[0].status).toBe('failed');
    expect(t.logs[0].error).toMatch(/token refresh failed/i);
    expect(t.redis.releaseLock).toHaveBeenCalled();
  });
});

describe('QuickbooksService.getSuspectSyncs', () => {
  it('lists success rows without receipt id and writes nothing', async () => {
    const t = setup();
    t.logs.push(
      { id: 'a', invoiceId: 'i1', status: 'success', salesReceiptId: null, amountCents: 100, currency: 'usd', createdAt: new Date() },
      { id: 'b', invoiceId: 'i2', status: 'success', salesReceiptId: null, amountCents: 300, currency: 'usd', createdAt: new Date() },
      { id: 'c', invoiceId: 'i2', status: 'success', salesReceiptId: '9', amountCents: 300, currency: 'usd', createdAt: new Date() },
      { id: 'd', invoiceId: 'i3', status: 'failed', salesReceiptId: null, amountCents: 5, currency: 'usd', createdAt: new Date() },
    );
    const r = await t.svc.getSuspectSyncs();
    expect(r.count).toBe(2);
    expect(r.totalAmountCents).toBe(400);
    expect(r.rows.map((x) => [x.id, x.hasReceiptElsewhere]).sort()).toEqual([['a', false], ['b', true]]);
    expect(t.prisma.quickbooksSyncLog.create).not.toHaveBeenCalled();
    expect(t.prisma.quickbooksSyncLog.updateMany).not.toHaveBeenCalled();
    expect(mAxios.post).not.toHaveBeenCalled();
  });
});
