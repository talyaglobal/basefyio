import { PassThrough } from 'stream';
import {
  BackendKeyScanner,
  CancelKeyRegistry,
  DenyList,
  DIRECT_DEFAULTS,
  DirectLimits,
  DirectSessions,
  logName,
  mockRoleName,
  MockRoleRewriter,
} from './gate-direct';
import { DIRECT_MESSAGES, directSessionRefusal, directStartupRefusal, wantsReplication } from './gate-server';

const msg = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

describe('DirectLimits', () => {
  it('caps per project and in total, and a release happens once', () => {
    const l = new DirectLimits(2, 3);
    const a1 = l.acquire('a');
    const a2 = l.acquire('a');
    expect(a1.ok && a2.ok).toBe(true);
    expect(l.acquire('a')).toEqual({ ok: false, scope: 'project' });
    const b1 = l.acquire('b');
    expect(b1.ok).toBe(true);
    expect(l.acquire('c')).toEqual({ ok: false, scope: 'total' });
    expect(l.active).toBe(3);
    if (a1.ok) {
      a1.release();
      a1.release();
    }
    expect(l.active).toBe(2);
    expect(l.activeFor('a')).toBe(1);
    expect(l.acquire('c').ok).toBe(true);
  });
});

describe('DirectLimits: sessions that have not signed in', () => {
  it('bounds pending sessions in total and per trusted address, never per unknown address', () => {
    const l = new DirectLimits(3, 12, 3, 2);
    const a = l.acquirePending('203.0.113.5');
    const b = l.acquirePending('203.0.113.5');
    expect(a.ok && b.ok).toBe(true);
    expect(l.acquirePending('203.0.113.5')).toEqual({ ok: false, scope: 'pending-address' });
    const c = l.acquirePending(null);
    expect(c.ok).toBe(true);
    expect(l.acquirePending(null)).toEqual({ ok: false, scope: 'pending' });
    expect(l.pending).toBe(3);
    // Pending sessions do not use the project's authenticated slots.
    expect(l.hasRoom('p')).toEqual({ ok: true });
    expect(l.active).toBe(0);
    if (a.ok) {
      a.release();
      a.release();
    }
    expect(l.pending).toBe(2);
    expect(l.acquirePending('203.0.113.5').ok).toBe(true);
  });

  it('defaults fit 4 API replicas on a 300-connection PostgreSQL', () => {
    expect(DIRECT_DEFAULTS.perProject).toBeLessThanOrEqual(DIRECT_DEFAULTS.total);
    expect(4 * (DIRECT_DEFAULTS.total + DIRECT_DEFAULTS.pending)).toBeLessThanOrEqual(72);
    expect(DIRECT_DEFAULTS.authTimeoutMs).toBeGreaterThanOrEqual(10_000);
    expect(DIRECT_DEFAULTS.authTimeoutMs).toBeLessThanOrEqual(15_000);
  });
});

describe('DirectSessions', () => {
  it('ends the sessions a reload no longer allows, once', () => {
    const reg = new DirectSessions();
    const ended: string[] = [];
    const mk = (user: string) => ({ host: 'h', projectId: 'p', database: 'd', user, clientIp: null, end: (why: string) => ended.push(`${user}:${why}`) });
    const forgetA = reg.add(mk('a'));
    reg.add(mk('b'));
    expect(reg.revalidate((s) => (s.user === 'b' ? 'gone' : null))).toBe(1);
    expect(ended).toEqual(['b:gone']);
    forgetA();
    expect(reg.size).toBe(1);
  });

  it('directSessionRefusal: host gone, role removed, address no longer allowed', () => {
    const s = { host: 'p1.db.test', projectId: 'p1', database: 'kb', user: 'kb_user', clientIp: '198.51.100.1' };
    const tls = (roles: string[], projectId = 'p1') => ({ lookup: (n: string) => (n === 'p1.db.test' ? { host: n, projectId, database: 'kb', roles: new Set(roles), context: null as any } : null) }) as any;
    const open = { version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} } as any;
    expect(directSessionRefusal(s, tls(['kb_user']), open)).toBeNull();
    expect(directSessionRefusal(s, null, open)).toBe('project host removed');
    expect(directSessionRefusal(s, tls(['kb_user'], 'p2'), open)).toBe('project host removed');
    expect(directSessionRefusal(s, tls(['other']), open)).toBe('role or database removed');
    const locked = { ...open, databases: { kb: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } } };
    expect(directSessionRefusal(s, tls(['kb_user']), locked)).toBe('address no longer allowed');
  });
});

describe('names in log lines and mock roles', () => {
  it('quotes and bounds client-controlled names', () => {
    expect(logName('a\nb')).not.toContain('\n');
    expect(logName('line\n2026 forged')).toBe(JSON.stringify('line\n2026 forged'));
    expect(logName('z'.repeat(500)).length).toBeLessThan(100);
  });

  it('a mock role name is stable, never a real role name, and per host and user', () => {
    const m = mockRoleName('h1', 'postgres');
    expect(m).toBe(mockRoleName('h1', 'postgres'));
    expect(m).not.toBe(mockRoleName('h2', 'postgres'));
    expect(m).toMatch(/^bf_gate_nologin_[0-9a-f]{24}$/);
    expect(m.length).toBeLessThanOrEqual(63);
  });

  it("puts the client's own user name back into PostgreSQL's answer, and ends on anything but a refusal", async () => {
    const mock = mockRoleName('h', 'postgres');
    let unexpected = 0;
    const rw = new MockRoleRewriter(mock, 'postgres', () => unexpected++);
    const out: Buffer[] = [];
    rw.on('data', (d) => out.push(d));
    const sasl = msg('R', Buffer.concat([Buffer.from([0, 0, 0, 10]), Buffer.from('SCRAM-SHA-256\0\0')]));
    const err = msg('E', Buffer.from(`SFATAL\0C28P01\0Mpassword authentication failed for user "${mock}"\0\0`));
    const whole = Buffer.concat([sasl, err]);
    for (let i = 0; i < whole.length; i += 7) rw.write(whole.subarray(i, i + 7));
    await new Promise((r) => setImmediate(r));
    const got = Buffer.concat(out);
    expect(got).toEqual(Buffer.concat([sasl, msg('E', Buffer.from('SFATAL\0C28P01\0Mpassword authentication failed for user "postgres"\0\0'))]));
    expect(got.toString()).not.toContain('bf_gate');
    rw.write(msg('Z', Buffer.from('I')));
    expect(unexpected).toBe(1);
  });
});

describe('CancelKeyRegistry', () => {
  it('finds a session by pid and secret, and forgets it', () => {
    const r = new CancelKeyRegistry();
    const key = Buffer.from([0, 0, 0x30, 0x39, 1, 2, 3, 4]);
    const forget = r.register(key, { host: 'pg', port: 5432 });
    const cancel = Buffer.concat([Buffer.from([0, 0, 0, 16, 4, 210, 22, 46]), key]);
    expect(r.lookup(cancel)).toEqual({ host: 'pg', port: 5432 });
    expect(r.lookup(Buffer.concat([cancel.subarray(0, 15), Buffer.from([5])]))).toBeNull();
    forget();
    expect(r.lookup(cancel)).toBeNull();
    expect(r.size).toBe(0);
  });
});

describe('BackendKeyScanner', () => {
  it('reports BackendKeyData across chunk boundaries and passes every byte through', async () => {
    const keys: Buffer[] = [];
    const s = new BackendKeyScanner((k) => keys.push(k));
    const out = new PassThrough();
    const got: Buffer[] = [];
    out.on('data', (d) => got.push(d));
    s.pipe(out);
    const stream = Buffer.concat([
      msg('R', Buffer.from([0, 0, 0, 0])),
      msg('S', Buffer.from('server_version\x0016\x00')),
      msg('K', Buffer.from([0, 0, 0, 42, 9, 8, 7, 6])),
      msg('Z', Buffer.from('I')),
      msg('K', Buffer.from([0, 0, 0, 1, 1, 1, 1, 1])), // after ReadyForQuery: not looked at
    ]);
    for (let i = 0; i < stream.length; i += 3) s.write(stream.subarray(i, i + 3));
    s.end();
    await new Promise((r) => out.on('end', r));
    expect(keys).toEqual([Buffer.from([0, 0, 0, 42, 9, 8, 7, 6])]);
    expect(Buffer.concat(got)).toEqual(stream);
  });

  it('can replace the first ReadyForQuery with a refusal and drop everything after it', async () => {
    const s = new BackendKeyScanner({ onReady: () => Buffer.from('REFUSED') });
    const got: Buffer[] = [];
    s.on('data', (d) => got.push(d));
    const ended = new Promise((r) => s.on('end', r));
    const auth = msg('R', Buffer.from([0, 0, 0, 0]));
    s.write(Buffer.concat([auth, msg('Z', Buffer.from('I')), msg('D', Buffer.from('secret'))]));
    s.write(Buffer.from('more'));
    s.end();
    await ended;
    expect(Buffer.concat(got)).toEqual(Buffer.concat([auth, Buffer.from('REFUSED')]));
  });

  it('stops looking at an ErrorResponse', () => {
    const keys: Buffer[] = [];
    const s = new BackendKeyScanner((k) => keys.push(k));
    s.resume();
    s.write(Buffer.concat([msg('E', Buffer.from('SFATAL\0\0')), msg('K', Buffer.alloc(8, 1))]));
    expect(keys).toEqual([]);
  });
});

describe('direct listener startup checks', () => {
  const project = { database: 'kb_orders', roles: new Set(['kb_user_orders', 'kb_user_orders_readonly']) };
  const p = (database: string, user: string, params: Record<string, string> = {}) => ({ database, user, params: { user, database, ...params } });

  it('lets the project owner and its other login roles into its own database', () => {
    expect(directStartupRefusal(project, p('kb_orders', 'kb_user_orders'))).toBeNull();
    expect(directStartupRefusal(project, p('kb_orders', 'kb_user_orders_readonly'))).toBeNull();
  });

  it('refuses another database, a platform role, an unknown role, all with the same message', () => {
    const refusals = [
      directStartupRefusal(project, p('kb_other', 'kb_user_orders')),
      directStartupRefusal(project, p('postgres', 'postgres')),
      directStartupRefusal(project, p('kb_orders', 'postgres')),
      directStartupRefusal(project, p('kb_orders', 'basefyio')),
      directStartupRefusal(project, p('kb_orders', 'no_such_role')),
    ];
    for (const r of refusals) expect(r).toEqual({ code: '28000', message: DIRECT_MESSAGES.mismatch, mismatch: true });
  });

  it('refuses platform roles and databases even when a project row lists them', () => {
    const bad = { database: 'kb_orders', roles: new Set(['kb_user_orders', 'postgres', 'streaming_replica', 'cnpg_pooler_pgbouncer', 'pg_monitor', 'basefyio']) };
    for (const role of ['postgres', 'streaming_replica', 'cnpg_pooler_pgbouncer', 'pg_monitor', 'basefyio', 'POSTGRES']) {
      expect(directStartupRefusal(bad, p('kb_orders', role))?.mismatch).toBe(true);
    }
    const platformDb = { database: 'keycloak', roles: new Set(['kb_user_orders']) };
    expect(directStartupRefusal(platformDb, p('keycloak', 'kb_user_orders'))?.mismatch).toBe(true);
    const custom = new DenyList({ roles: ['platform_owner'], databases: ['platform_db'] });
    expect(directStartupRefusal({ database: 'platform_db', roles: new Set(['x']) }, p('platform_db', 'x'), custom)?.mismatch).toBe(true);
    expect(directStartupRefusal({ database: 'kb', roles: new Set(['platform_owner']) }, p('kb', 'platform_owner'), custom)?.mismatch).toBe(true);
    expect(DenyList.fromLists('a, b', 'c').role('b')).toBe(true);
  });

  it('refuses a connection without a project host, and replication', () => {
    expect(directStartupRefusal(null, p('kb_orders', 'kb_user_orders'))).toEqual({ code: '28000', message: DIRECT_MESSAGES.unknownHost });
    expect(directStartupRefusal(project, p('kb_orders', 'kb_user_orders', { replication: 'database' }))?.message).toBe(DIRECT_MESSAGES.replication);
    expect(directStartupRefusal(project, p('kb_orders', 'kb_user_orders', { replication: 'true' }))?.message).toBe(DIRECT_MESSAGES.replication);
    expect(wantsReplication({ replication: 'false' })).toBe(false);
    expect(wantsReplication({ replication: 'OFF' })).toBe(false);
    expect(wantsReplication({ replication: '1' })).toBe(true);
    expect(wantsReplication({})).toBe(false);
  });

  it('never names another project, database or role in a refusal', () => {
    for (const m of Object.values(DIRECT_MESSAGES)) expect(m).not.toMatch(/kb_|exist/);
  });
});
