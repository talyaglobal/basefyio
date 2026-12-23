import axios from 'axios';
import { QuickbooksService, qbLiteral } from './quickbooks.service';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;

const KEY = 'a-test-only-encryption-key';

function world(o: { conn?: any; invoice?: any; account?: any } = {}) {
  const state: any = { conn: o.conn ?? null, logs: [] as any[] };
  const redisStore = new Map<string, string>();
  const redis: any = {
    set: jest.fn(async (k: string, v: string) => void redisStore.set(k, v)),
    get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
    del: jest.fn(async (k: string) => void redisStore.delete(k)),
  };
  const prisma: any = {
    quickbooksConnection: {
      findUnique: jest.fn(async () => state.conn),
      upsert: jest.fn(async ({ create }: any) => (state.conn = { autoCreate: true, ...create })),
      update: jest.fn(async ({ data }: any) => (state.conn = { ...state.conn, ...data })),
      delete: jest.fn(async () => (state.conn = null)),
    },
    quickbooksSyncLog: { create: jest.fn(async ({ data }: any) => void state.logs.push(data)) },
    invoice: { findUnique: jest.fn(async () => o.invoice ?? null) },
    billingAccount: { findUnique: jest.fn(async () => o.account ?? null) },
    subscription: { findUnique: jest.fn(async () => null) },
  };
  const config: any = {
    get: (k: string) =>
      ({ 'quickbooks.clientId': 'cid', 'quickbooks.clientSecret': 'cs', 'quickbooks.redirectUri': 'https://x.test/cb' })[k],
  };
  return { service: new QuickbooksService(prisma, config, redis) as any, prisma, redis, redisStore, state };
}

const invoice = {
  id: 'inv1', teamId: 'team-1234567', amountPaid: 1999, currency: 'usd', lineItems: [], team: { name: 'Acme' },
  createdAt: new Date('2026-12-01T10:00:00Z'), periodStart: null, periodEnd: null, stripeInvoiceId: null,
};

beforeEach(() => {
  process.env.QB_ENCRYPTION_KEY = KEY;
  http.get.mockReset();
  http.post.mockReset();
});
afterAll(() => delete process.env.QB_ENCRYPTION_KEY);

describe('qbLiteral', () => {
  it.each([
    ["O'Neil", "'O\\'Neil'"],
    ['back\\', "'back\\\\'"],
    ["x\\' OR Id > '0", "'x\\\\\\' OR Id > \\'0'"],
    ['plain', "'plain'"],
  ])('quotes %j', (raw, quoted) => expect(qbLiteral(raw)).toBe(quoted));

  it('never leaves an unescaped quote inside the literal', () => {
    for (const raw of ["'", "\\'", "\\\\'", "a\\", "''\\"]) {
      const inner = qbLiteral(raw).slice(1, -1);
      expect(inner.replace(/\\[\\']/g, '')).not.toMatch(/['\\]/);
    }
  });
});

describe('token storage', () => {
  it('round-trips and never stores the token itself', () => {
    const { service } = world();
    const blob = service.encrypt('secret-token');
    expect(blob).not.toContain('secret-token');
    expect(service.decrypt(blob)).toBe('secret-token');
    expect(service.encrypt('secret-token')).not.toBe(blob);
  });

  it('refuses a changed ciphertext', () => {
    const { service } = world();
    const [iv, tag, data] = service.encrypt('secret-token').split(':');
    const bytes = Buffer.from(data, 'base64');
    bytes[0] ^= 1;
    expect(() => service.decrypt([iv, tag, bytes.toString('base64')].join(':'))).toThrow();
  });

  it.each([undefined, '', 'short'])('refuses to run with the key %j', (key) => {
    if (key === undefined) delete process.env.QB_ENCRYPTION_KEY;
    else process.env.QB_ENCRYPTION_KEY = key;
    expect(() => world().service.encrypt('x')).toThrow(/QB_ENCRYPTION_KEY/);
  });
});

describe('OAuth callback', () => {
  it('refuses an unknown state without calling Intuit', async () => {
    await expect(world().service.handleCallback('code', '1', 'forged')).rejects.toThrow(/state/);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('accepts its own state once and stores encrypted tokens', async () => {
    const w = world();
    const state = new URL(await w.service.getAuthorizeUrl('u1')).searchParams.get('state')!;
    http.post.mockResolvedValue({ data: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } });
    http.get.mockResolvedValue({ data: { CompanyInfo: { CompanyName: 'Acme' } } });
    await w.service.handleCallback('code', '42', state);
    expect(w.state.conn).toMatchObject({ realmId: '42', companyName: 'Acme', connectedByUserId: 'u1' });
    expect(w.service.decrypt(w.state.conn.accessToken)).toBe('at');
    await expect(w.service.handleCallback('code', '42', state)).rejects.toThrow(/state/);
  });
});

describe('recordSale', () => {
  const connected = (w: any, over = {}) =>
    (w.state.conn = {
      realmId: '42', autoCreate: true, expiresAt: new Date(Date.now() + 3_600_000),
      accessToken: w.service.encrypt('at'), refreshToken: w.service.encrypt('rt'), ...over,
    });

  it('does nothing when not connected, switched off or unpaid', async () => {
    const off = world({ invoice });
    await off.service.recordSale('inv1');
    connected(off, { autoCreate: false });
    await off.service.recordSale('inv1');
    const unpaid = world({ invoice: { ...invoice, amountPaid: 0 } });
    connected(unpaid);
    await unpaid.service.recordSale('inv1');
    expect(http.post).not.toHaveBeenCalled();
    expect([...off.state.logs, ...unpaid.state.logs]).toEqual([]);
  });

  it('looks the customer up with an escaped name and books cents as currency units', async () => {
    const w = world({ invoice, account: { companyName: "x\\' OR Id > '0" } });
    connected(w);
    http.get.mockImplementation(async (url: string) => {
      const q = decodeURIComponent(url);
      return { data: { QueryResponse: q.includes('FROM Item') ? { Item: [{ Id: '9' }] } : { Customer: [{ Id: '7' }] } } };
    });
    http.post.mockResolvedValue({ data: { SalesReceipt: { Id: '55' } }, headers: { intuit_tid: 't1' } });
    await w.service.recordSale('inv1');
    expect(decodeURIComponent(http.get.mock.calls[0][0])).toContain("DisplayName = 'x\\\\\\' OR Id > \\'0'");
    const body: any = http.post.mock.calls[0][1];
    expect(body).toMatchObject({ CustomerRef: { value: '7' }, CurrencyRef: { value: 'USD' }, TxnDate: '2026-12-01' });
    expect(body.Line[0].Amount).toBe(19.99);
    expect(w.state.logs).toEqual([expect.objectContaining({ status: 'success', salesReceiptId: '55', amountCents: 1999 })]);
  });

  it('logs a failure and never throws into the payment flow', async () => {
    const w = world({ invoice });
    connected(w);
    http.get.mockRejectedValue(new Error('down'));
    await expect(w.service.recordSale('inv1')).resolves.toBeUndefined();
    expect(w.state.logs).toEqual([expect.objectContaining({ status: 'failed', error: 'down' })]);
  });

  it('refreshes an expired token and keeps the new pair', async () => {
    const w = world({ invoice });
    connected(w, { expiresAt: new Date(0) });
    http.post.mockResolvedValue({ data: { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 } });
    await expect(w.service.getValidToken()).resolves.toEqual({ accessToken: 'at2', realmId: '42' });
    expect(w.service.decrypt(w.state.conn.refreshToken)).toBe('rt2');
  });
});
