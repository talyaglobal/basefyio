import { PassThrough } from 'stream';
import {
  AuthFailureTemplate,
  authSasl,
  clipName,
  frame,
  negotiateProtocol,
  parseSaslFinal,
  parseSaslInitial,
  preciseDelay,
  ScramGuard,
  ScramMock,
  SignInTiming,
} from './gate-scram';

const initial = (mech: string, data: string) => {
  const l = Buffer.alloc(4);
  l.writeInt32BE(Buffer.byteLength(data));
  return Buffer.concat([Buffer.from(`${mech}\0`), l, Buffer.from(data)]);
};
const fields = (b: Buffer) => b.subarray(5).toString().split('\0').filter(Boolean);

describe('gate SCRAM pieces', () => {
  it('AuthenticationSASL is byte for byte what PostgreSQL sends over plain TCP', () => {
    expect(authSasl()).toEqual(Buffer.from('R\0\0\0\x17\0\0\0\x0aSCRAM-SHA-256\0\0', 'latin1'));
  });

  it('accepts what clients send and refuses the rest with PostgreSQL 16 wording', () => {
    expect(parseSaslInitial(0x70, initial('SCRAM-SHA-256', 'n,,n=,r=abc'))).toEqual({ ok: true, gs2: 'n,,', clientNonce: 'abc', clientFirstBare: 'n=,r=abc' });
    expect(parseSaslInitial(0x70, initial('SCRAM-SHA-256', 'y,,n=x,r=abc')).ok).toBe(true);
    const err = (r: any) => fields(r.error);
    expect(err(parseSaslInitial(0x70, initial('SCRAM-SHA-256-PLUS', 'p=tls-server-end-point,,n=,r=a')))).toContain('Mclient selected an invalid SASL authentication mechanism');
    expect(err(parseSaslInitial(0x70, initial('SCRAM-SHA-256', 'xyz')))).toContain(`DUnexpected channel-binding flag "'x'".`);
    expect(err(parseSaslInitial(0x51, Buffer.from('select 1\0')))).toContain('Mexpected SASL response, got message type 81');
    expect(err(parseSaslInitial(0x70, initial('SCRAM-SHA-256', 'n,,n=,r=a,b=c')))).toContain('Mmalformed SCRAM message');
    const proof = Buffer.alloc(32, 7).toString('base64');
    const exp = { gs2: 'n,,', nonce: 'abcdef' };
    expect(parseSaslFinal(0x70, Buffer.from(`c=biws,r=abcdef,p=${proof}`), exp)).toEqual({ ok: true });
    expect(err(parseSaslFinal(0x70, Buffer.from(`c=biws,r=abcdeX,p=${proof}`), exp))).toContain('DNonce does not match.');
    expect(err(parseSaslFinal(0x70, Buffer.from(`c=eSws,r=abcdef,p=${proof}`), exp))).toContain('MSCRAM channel binding check failed');
    expect(err(parseSaslFinal(0x70, Buffer.from('c=biws,r=abcdef,p=AAAA'), exp))).toContain('DMalformed proof in client-final-message.');
  });

  it('a mock salt is 16 bytes, stable per secret, host and user', () => {
    const m = new ScramMock(Buffer.from('s1'));
    expect(Buffer.from(m.salt('h', 'u'), 'base64')).toHaveLength(16);
    expect(m.salt('h', 'u')).toBe(new ScramMock(Buffer.from('s1')).salt('h', 'u'));
    expect(m.salt('h', 'u')).not.toBe(m.salt('h2', 'u'));
    expect(m.salt('h', 'u')).not.toBe(m.salt('h', 'u2'));
    expect(m.salt('h', 'u')).not.toBe(new ScramMock(Buffer.from('s2')).salt('h', 'u'));
    const sf = m.serverFirst('c'.repeat(24), 'h', 'u');
    expect(sf.text).toMatch(/^r=c{24}[A-Za-z0-9+/]{24},s=[A-Za-z0-9+/]{22}==,i=4096$/);
    expect(() => new ScramMock(Buffer.alloc(0))).toThrow();
  });

  it('the failure template starts as PostgreSQL 16 and learns the server in use', () => {
    const t = new AuthFailureTemplate();
    expect(fields(t.render('bob'))).toEqual(['SFATAL', 'VFATAL', 'C28P01', 'Mpassword authentication failed for user "bob"', 'Fauth.c', 'L331', 'Rauth_failed']);
    expect(t.learn(Buffer.from('SFATAL\0C08P01\0Mother\0\0'), 'x')).toBe(false);
    expect(t.learn(Buffer.from('SFATAL\0VFATAL\0C28P01\0MPasswort-Authentifizierung für Benutzer »kb« fehlgeschlagen "kb"\0Fauth.c\0L335\0Rauth_failed\0\0'), 'kb')).toBe(true);
    expect(fields(t.render('eve'))).toEqual(['SFATAL', 'VFATAL', 'C28P01', 'MPasswort-Authentifizierung für Benutzer »kb« fehlgeschlagen "eve"', 'Fauth.c', 'L335', 'Rauth_failed']);
  });

  it('names are cut to 63 bytes on a character boundary; unknown protocol options are negotiated', () => {
    expect(clipName('a'.repeat(70))).toBe('a'.repeat(63));
    expect(Buffer.byteLength(clipName('ü'.repeat(40)))).toBe(62);
    expect(negotiateProtocol({ user: 'u' })).toBeNull();
    expect(negotiateProtocol({ user: 'u', '_pq_.x': '1' })).toEqual(frame('v', Buffer.from('\0\x03\0\0\0\0\0\x01_pq_.x\0', 'latin1')));
  });

  it('timing follows the median of recent sign-ins, with a bounded spread', () => {
    const t = new SignInTiming({ first: 5 }, () => 0.5);
    expect(t.mean('first')).toBe(5);
    t.observe('first', 40); // a cold first sign-in
    for (let i = 0; i < 14; i++) t.observe('first', 1.5);
    expect(t.mean('first')).toBe(1.5);
    expect(t.delay('first')).toBeCloseTo(1.5);
    t.observe('first', 1e9);
    expect(t.mean('first')).toBe(1.5);
  });

  describe('preciseDelay', () => {
    // A clock, a timer and an event loop the test moves by hand: on a busy machine real time proves nothing.
    let now: number;
    let turns: Array<() => void>;
    let timers: Map<number, { ms: number; fn: () => void }>;
    const turn = () => turns.splice(0).forEach((fn) => fn());

    beforeEach(() => {
      now = 1000;
      turns = [];
      timers = new Map();
      let id = 0;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
      jest.spyOn(global, 'setImmediate').mockImplementation(((fn: () => void) => void turns.push(fn)) as any);
      jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => (timers.set(++id, { ms, fn }), id)) as any);
      jest.spyOn(global, 'clearTimeout').mockImplementation(((t: number) => void timers.delete(t)) as any);
    });
    afterEach(() => jest.restoreAllMocks());

    it('waits below a millisecond without a timer, and never runs early', () => {
      const fn = jest.fn();
      preciseDelay(0.4, fn);
      expect(timers.size).toBe(0); // a timer waits at least 1 ms
      now += 0.39;
      turn();
      expect(fn).not.toHaveBeenCalled();
      now += 0.02;
      turn();
      expect(fn).toHaveBeenCalledTimes(1);
      turn();
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('uses a timer for most of a longer wait, then event-loop turns', () => {
      const fn = jest.fn();
      preciseDelay(3, fn);
      expect(turns).toHaveLength(0);
      const [timer] = [...timers.values()];
      expect(timer.ms).toBe(1.5);
      now += 1.5;
      timer.fn();
      expect(fn).not.toHaveBeenCalled();
      now += 1.5;
      turn();
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('can be cancelled while the timer runs and while it waits for a turn', () => {
      const fn = jest.fn();
      preciseDelay(3, fn)();
      expect(timers.size).toBe(0);
      const cancel = preciseDelay(0.4, fn);
      cancel();
      now += 10;
      turn();
      expect(fn).not.toHaveBeenCalled();
    });
  });

  it('the guard passes well-formed messages after the request and rejects a malformed one without passing it', async () => {
    const rejected: Array<Buffer | null> = [];
    const g = new ScramGuard((e) => rejected.push(e));
    const out: Buffer[] = [];
    g.pipe(new PassThrough()).on('data', (d) => out.push(d));
    const first = frame('p', initial('SCRAM-SHA-256', 'n,,n=,r=abc'));
    g.write(first);
    await new Promise((r) => setImmediate(r));
    expect(out).toEqual([]); // held until PostgreSQL has asked
    g.serverSaid({ kind: 'sasl' });
    await new Promise((r) => setImmediate(r));
    expect(Buffer.concat(out)).toEqual(first);
    g.serverSaid({ kind: 'continue', text: `r=abcXYZ,s=${Buffer.alloc(16).toString('base64')},i=4096` });
    g.write(frame('p', Buffer.from('c=biws,r=abcXY,p=' + Buffer.alloc(32).toString('base64'))));
    await new Promise((r) => setImmediate(r));
    expect(fields(rejected[0]!)).toContain('DNonce does not match.');
    expect(Buffer.concat(out)).toEqual(first);
  });
});
