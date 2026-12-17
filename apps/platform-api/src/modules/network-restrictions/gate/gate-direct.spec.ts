import { PassThrough } from 'stream';
import { BackendKeyScanner, CancelKeyRegistry, DirectLimits } from './gate-direct';
import { DIRECT_MESSAGES, directStartupRefusal, wantsReplication } from './gate-server';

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
    for (const r of refusals) expect(r).toEqual({ code: '28000', message: DIRECT_MESSAGES.mismatch });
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
