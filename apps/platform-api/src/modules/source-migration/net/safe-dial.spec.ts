jest.mock('axios', () => ({ __esModule: true, default: { request: jest.fn() } }));

import axios from 'axios';
import { Client } from 'pg';
import {
  SafeDialer,
  SafeDialError,
  dnsServersFrom,
  isAllowedSourcePort,
  isClusterInternalName,
  publicDns,
  parseDenyCidrs,
  safeDialEnabled,
  type ResolvedAddress,
} from './safe-dial';

const PUBLIC_V4 = '93.184.215.14';
const PUBLIC_V6 = '2606:2800:21f:cb07:6820:80da:af6b:8b2c';

/** A resolver that answers each name from a table, one answer list per call (the last one repeats). */
function resolverOf(table: Record<string, Array<ResolvedAddress[]>>) {
  const calls: Record<string, number> = {};
  const fn = jest.fn(async (host: string) => {
    const answers = table[host];
    if (!answers) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    const i = Math.min(calls[host] ?? 0, answers.length - 1);
    calls[host] = (calls[host] ?? 0) + 1;
    return answers[i];
  });
  return fn;
}

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });
const v6 = (address: string): ResolvedAddress => ({ address, family: 6 });

function dialer(table: Record<string, Array<ResolvedAddress[]>>, denyCidrs = '') {
  const resolve = resolverOf(table);
  const warn = jest.fn();
  return { d: new SafeDialer({ resolve, denyCidrs, warn }), resolve, warn };
}

describe('SafeDialer.check', () => {
  it('resolves a public name and returns the address to connect to', async () => {
    const { d } = dialer({ 'db.example.com': [[v4(PUBLIC_V4)]] });
    await expect(d.check('db.example.com', 5432)).resolves.toEqual({
      host: 'db.example.com',
      address: PUBLIC_V4,
      family: 4,
      port: 5432,
    });
  });

  it('prefers an IPv4 answer when the name has both families', async () => {
    const { d } = dialer({ 'db.example.com': [[v6(PUBLIC_V6), v4(PUBLIC_V4)]] });
    await expect(d.check('db.example.com', 5432)).resolves.toMatchObject({ address: PUBLIC_V4, family: 4 });
  });

  it.each([
    ['RFC 1918', '10.0.0.5'],
    ['RFC 1918 (172.16/12)', '172.20.1.1'],
    ['RFC 1918 (192.168/16)', '192.168.1.10'],
    ['loopback', '127.0.0.1'],
    ['cloud metadata', '169.254.169.254'],
    ['link-local', '169.254.10.1'],
    ['carrier-grade NAT', '100.64.0.1'],
    ['this network', '0.0.0.0'],
    ['multicast', '224.0.0.1'],
    ['IPv6 loopback', '::1'],
    ['IPv6 unspecified', '::'],
    ['IPv6 link-local', 'fe80::1'],
    ['IPv6 unique local', 'fd12:3456::1'],
    ['IPv6 metadata (fd00:ec2::254)', 'fd00:ec2::254'],
    ['IPv4-mapped loopback, dotted', '::ffff:127.0.0.1'],
    ['IPv4-mapped loopback, hex', '::ffff:7f00:1'],
    ['IPv4-mapped private, long form', '0:0:0:0:0:ffff:0a00:0001'],
    ['IPv4-mapped metadata', '::ffff:169.254.169.254'],
    ['NAT64 of a private address', '64:ff9b::a00:1'],
    ['6to4 of a private address', '2002:a00:1::1'],
  ])('refuses a name that resolves to %s', async (_what, address) => {
    const { d } = dialer({ 'db.example.com': [[{ address, family: address.includes(':') ? 6 : 4 }]] });
    await expect(d.check('db.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it.each(['10.0.0.5', '127.0.0.1', '169.254.169.254', '::1', '[::1]', '::ffff:127.0.0.1', '[::ffff:10.0.0.1]', 'fe80::1'])(
    'refuses the address literal %s without resolving anything',
    async (host) => {
      const { d, resolve } = dialer({});
      await expect(d.check(host, 5432)).rejects.toBeInstanceOf(SafeDialError);
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('accepts public address literals of both families', async () => {
    const { d } = dialer({});
    await expect(d.check(PUBLIC_V4, 5432)).resolves.toMatchObject({ address: PUBLIC_V4, family: 4 });
    await expect(d.check(`[${PUBLIC_V6}]`, 5432)).resolves.toMatchObject({ address: PUBLIC_V6, family: 6 });
  });

  it('refuses when ANY answer is private, not just the first', async () => {
    const { d } = dialer({ 'db.example.com': [[v4(PUBLIC_V4), v4('10.1.2.3')]] });
    await expect(d.check('db.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it.each(['localhost', 'postgres', 'db.local', 'kube.internal', 'x.localhost', 'pg-rw.basefyio-data.svc.cluster.local'])(
    'refuses the inside-only name %s before any lookup',
    async (host) => {
      const { d, resolve } = dialer({ [host]: [[v4(PUBLIC_V4)]] });
      await expect(d.check(host, 5432)).rejects.toMatchObject({ code: 'not_allowed' });
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('refuses an integer or hex spelling of loopback that the system resolver would turn into 127.0.0.1', async () => {
    const { d } = dialer({ '0x7f.1': [[v4('127.0.0.1')]] });
    await expect(d.check('2130706433', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(d.check('0x7f.1', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('says a name that does not resolve is unresolvable, not refused', async () => {
    const { d } = dialer({});
    await expect(d.check('nothing.example.com', 5432)).rejects.toMatchObject({ code: 'unresolvable' });
  });

  it('refuses the same way whatever the private address was (no network mapping by message)', async () => {
    const { d } = dialer({ 'a.example.com': [[v4('10.0.0.1')]], 'b.example.com': [[v4('127.0.0.1')]] });
    const a = await d.check('a.example.com', 5432).catch((e) => e.message);
    const b = await d.check('b.example.com', 5432).catch((e) => e.message);
    expect(a).toBe(b);
    expect(a).not.toMatch(/10\.0\.0\.1|127/);
  });
});

describe('DNS rebinding', () => {
  it('checks again on every call: public at validation, private at connect is refused', async () => {
    const { d, resolve } = dialer({ 'rebind.example.com': [[v4(PUBLIC_V4)], [v4('169.254.169.254')]] });
    await expect(d.check('rebind.example.com', 5432)).resolves.toMatchObject({ address: PUBLIC_V4 });
    await expect(d.check('rebind.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  describe('node-postgres pool connections', () => {
    let superConnect: jest.SpyInstance;
    beforeEach(() => {
      superConnect = jest.spyOn(Client.prototype, 'connect').mockImplementation(async function (this: any) {
        return undefined;
      } as any);
    });
    afterEach(() => superConnect.mockRestore());

    it('every new connection re-resolves, connects to the checked address, and is refused once the name turns private', async () => {
      const { d, resolve } = dialer({ 'db.example.com': [[v4(PUBLIC_V4)], [v4('10.0.0.7')]] });
      const config = d.pgPoolConfig({ host: 'db.example.com', port: 5432, user: 'u', password: 'p', database: 'd' });
      const ClientClass = config.Client as any;

      const first = new ClientClass(config);
      await first.connect();
      expect(first.host).toBe(PUBLIC_V4);
      expect(first.connectionParameters.host).toBe(PUBLIC_V4);
      expect(superConnect).toHaveBeenCalledTimes(1);

      const second = new ClientClass(config);
      await expect(second.connect()).rejects.toMatchObject({ code: 'not_allowed' });
      expect(superConnect).toHaveBeenCalledTimes(1); // never dialled
      expect(resolve).toHaveBeenCalledTimes(2);
    });

    it('works with the callback form the pool uses', async () => {
      const { d } = dialer({ 'db.example.com': [[v4('192.168.0.9')]] });
      const config = d.pgPoolConfig({ host: 'db.example.com', port: 5432, user: 'u', password: 'p', database: 'd' });
      const client = new (config.Client as any)(config);
      const err = await new Promise((resolve) => client.connect(resolve));
      expect(err).toBeInstanceOf(SafeDialError);
      expect(superConnect).not.toHaveBeenCalled();
    });

    it('always asks for TLS, verified against the name, never plain', () => {
      const { d } = dialer({});
      const config = d.pgPoolConfig({ host: 'DB.Example.com.', port: 5432, user: 'u', password: 'p', database: 'd' });
      expect(config.host).toBe('db.example.com');
      expect(config.ssl).toMatchObject({ servername: 'db.example.com', rejectUnauthorized: true });
      expect(config.ssl).not.toBe(false);
    });
  });
});

describe('MIGRATION_DENY_CIDRS', () => {
  it('refuses our own public addresses (IPv4, IPv4-mapped, IPv6)', async () => {
    const { d } = dialer(
      {
        'lb.example.com': [[v4('203.0.114.20')]],
        'mapped.example.com': [[v6('::ffff:203.0.114.21')]],
        'node6.example.com': [[v6('2a01:4f8:c012::1')]],
        'ok.example.com': [[v4(PUBLIC_V4)]],
      },
      '203.0.114.0/24, 2a01:4f8:c012::/48',
    );
    await expect(d.check('lb.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(d.check('mapped.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(d.check('node6.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(d.check('203.0.114.99', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(d.check('ok.example.com', 5432)).resolves.toMatchObject({ address: PUBLIC_V4 });
  });

  describe('IPv6 forms that carry an IPv4 address (SEC-50)', () => {
    // 203.0.114.20 = cb00:7214; 10.0.0.1 = a00:1; 93.184.215.14 (PUBLIC_V4) = 5db8:d70e.
    const deny = '203.0.114.0/24';

    it.each([
      ['IPv4-mapped', '::ffff:cb00:7214'],
      ['IPv4-compatible, hex', '::cb00:7214'],
      ['IPv4-compatible, dotted', '::203.0.114.20'],
      ['NAT64 (64:ff9b::/96), hex', '64:ff9b::cb00:7214'],
      ['NAT64 (64:ff9b::/96), dotted', '64:ff9b::203.0.114.20'],
      ['NAT64, long form', '0064:ff9b:0000:0000:0000:0000:cb00:7214'],
      ['6to4 (2002::/16)', '2002:cb00:7214::1'],
      ['6to4, other interface id', '2002:cb00:7214:5:6:7:8:9'],
    ])('refuses a denied IPv4 address inside %s (%s)', async (_what, address) => {
      const { d } = dialer({ 'db.example.com': [[v6(address)]] }, deny);
      expect(d.isAllowedAddress(address)).toBe(false);
      await expect(d.check('db.example.com', 5432)).rejects.toMatchObject({ code: 'not_allowed' });
      await expect(d.check(`[${address}]`, 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    });

    it.each([
      ['IPv4-compatible, hex', '::a00:1'],
      ['IPv4-compatible, dotted', '::10.0.0.1'],
      ['IPv4-compatible loopback', '::127.0.0.1'],
      ['NAT64 (64:ff9b::/96)', '64:ff9b::10.0.0.1'],
      ['NAT64 of the metadata address', '64:ff9b::a9fe:a9fe'],
      ['NAT64 local-use (64:ff9b:1::/48), public IPv4', '64:ff9b:1::5db8:d70e'],
      ['NAT64 local-use (64:ff9b:1::/48), private IPv4', '64:ff9b:1:0:0:0:a00:1'],
      ['6to4 of a private address', '2002:a00:1::1'],
      ['6to4 of loopback', '2002:7f00:1::1'],
      ['Teredo (2001::/32)', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
      ['Teredo carrying a public address', '2001:0:5db8:d70e::1'],
    ])('refuses a private or non-routable %s (%s), with or without a deny list', (_what, address) => {
      expect(dialer({}).d.isAllowedAddress(address)).toBe(false);
      expect(dialer({}, deny).d.isAllowedAddress(address)).toBe(false);
    });

    it('accepts the same forms when they carry a public address outside the deny list', () => {
      const { d } = dialer({}, deny);
      for (const address of ['64:ff9b::5db8:d70e', '2002:5db8:d70e::1', '::ffff:5db8:d70e']) {
        expect(d.isAllowedAddress(address)).toBe(true);
      }
    });

    it('an IPv6 deny entry still matches the IPv6 form', () => {
      const { d } = dialer({}, '2002:cb00:7214::/48, 64:ff9b::/96');
      expect(d.isAllowedAddress('2002:cb00:7214::1')).toBe(false);
      expect(d.isAllowedAddress('64:ff9b::5db8:d70e')).toBe(false);
      expect(d.isAllowedAddress('2002:5db8:d70e::1')).toBe(true);
    });
  });

  it('a bare address is a single host', () => {
    const list = parseDenyCidrs('203.0.114.20');
    expect(list.check('203.0.114.20', 'ipv4')).toBe(true);
    expect(list.check('203.0.114.21', 'ipv4')).toBe(false);
  });

  it('a malformed entry refuses every dial (fail closed)', async () => {
    const { d } = dialer({ 'ok.example.com': [[v4(PUBLIC_V4)]] }, '203.0.114.0/24, not-a-cidr');
    await expect(d.check('ok.example.com', 5432)).rejects.toMatchObject({ code: 'misconfigured' });
    expect(d.isAllowedAddress(PUBLIC_V4)).toBe(false);
  });

  it.each(['10.0.0.0/33', '1.2.3.4/x', '::/129', '1.2.3.4/8/1'])('rejects the entry %s', (entry) => {
    expect(() => parseDenyCidrs(entry)).toThrow(SafeDialError);
  });

  it('reads the environment by default', async () => {
    const saved = process.env.MIGRATION_DENY_CIDRS;
    process.env.MIGRATION_DENY_CIDRS = `${PUBLIC_V4}/32`;
    try {
      const d = new SafeDialer({ resolve: resolverOf({}) });
      await expect(d.check(PUBLIC_V4, 5432)).rejects.toMatchObject({ code: 'not_allowed' });
    } finally {
      if (saved === undefined) delete process.env.MIGRATION_DENY_CIDRS;
      else process.env.MIGRATION_DENY_CIDRS = saved;
    }
  });
});

describe('ports', () => {
  it.each([5432, 3306, 27017, 11207, 18091, 443, 65535, 1024])('allows %i', (port) => {
    expect(isAllowedSourcePort(port)).toBe(true);
  });
  it.each([22, 25, 80, 1023, 2375, 2376, 2379, 2380, 6443, 10250, 10255, 0, 65536, 5432.5, NaN])('refuses %s', (port) => {
    expect(isAllowedSourcePort(port)).toBe(false);
  });
  it('a refused port is refused before any lookup', async () => {
    const { d, resolve } = dialer({ 'db.example.com': [[v4(PUBLIC_V4)]] });
    await expect(d.check('db.example.com', 6443)).rejects.toMatchObject({ code: 'bad_port' });
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('TLS options', () => {
  const certFor = (name: string) => ({ subject: { CN: name }, subjectaltname: `DNS:${name}` }) as any;

  it('verifies by default, against the name the user gave and not the address dialled', () => {
    const { d, warn } = dialer({});
    const opts = d.tlsOptions('db.example.com');
    expect(opts.rejectUnauthorized).toBe(true);
    expect(opts.servername).toBe('db.example.com');
    expect(opts.checkServerIdentity!(PUBLIC_V4, certFor('db.example.com'))).toBeUndefined();
    expect(opts.checkServerIdentity!('db.example.com', certFor('evil.example.net'))).toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('adds a pinned CA to the system roots, not instead of them', () => {
    const { d } = dialer({});
    const opts = d.tlsOptions('db.example.com', { ca: ['-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----'] });
    const ca = opts.ca as string[];
    expect(ca.length).toBeGreaterThan(10);
    expect(ca[ca.length - 1]).toContain('X');
  });

  it('trusts a certificate only when the user explicitly said so, and logs it', () => {
    const { d, warn } = dialer({});
    expect(d.tlsOptions('db.example.com', { trustCertificate: true })).toEqual({
      servername: 'db.example.com',
      rejectUnauthorized: false,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/certificate not verified/));
  });

  it.each([['the string "true"', 'true'], ['1', 1], ['an object', {}]])(
    'does not honour %s as trustCertificate',
    (_what, value) => {
      const { d, warn } = dialer({});
      expect(d.tlsOptions('db.example.com', { trustCertificate: value as any }).rejectUnauthorized).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('sends no SNI for an address literal and checks the certificate against the address', () => {
    const { d } = dialer({});
    const opts = d.tlsOptions(PUBLIC_V4);
    expect(opts.servername).toBeUndefined();
    expect(opts.rejectUnauthorized).toBe(true);
  });
});

describe('driver lookup hook', () => {
  it('answers with the checked address, and refuses an announced member on a private address', async () => {
    const { d } = dialer({ 'seed.example.com': [[v4(PUBLIC_V4)]], 'member.example.com': [[v4('10.9.9.9')]] });
    const lookup = d.lookup();
    const ok = await new Promise<any[]>((resolve) => lookup('seed.example.com', {}, (...args: any[]) => resolve(args)));
    expect(ok).toEqual([null, PUBLIC_V4, 4]);
    const all = await new Promise<any[]>((resolve) => lookup('seed.example.com', { all: true }, (...args: any[]) => resolve(args)));
    expect(all).toEqual([null, [{ address: PUBLIC_V4, family: 4 }]]);
    const bad = await new Promise<any[]>((resolve) => lookup('member.example.com', {}, (...args: any[]) => resolve(args)));
    expect(bad[0]).toBeInstanceOf(SafeDialError);
  });
});

describe('HTTPS sources', () => {
  const request = (axios as any).request as jest.Mock;
  beforeEach(() => request.mockReset());

  it('does not follow a redirect (a public server answering 302 to an internal URL)', async () => {
    const { d } = dialer({ 'api.example.com': [[v4(PUBLIC_V4)]] });
    request.mockResolvedValue({ status: 302, statusText: 'Found', headers: { location: 'http://169.254.169.254/' }, data: new ArrayBuffer(0) });
    await expect(d.fetch()('https://api.example.com/v1/x')).rejects.toThrow(/redirect not followed/);
    const cfg = request.mock.calls[0][0];
    expect(cfg.maxRedirects).toBe(0);
    expect(cfg.proxy).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('connects to the checked address through the pinned lookup', async () => {
    const { d } = dialer({ 'api.example.com': [[v4(PUBLIC_V4)]] });
    request.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: new ArrayBuffer(0) });
    await d.fetch()('https://api.example.com/v1/x');
    const cfg = request.mock.calls[0][0];
    const answer = await new Promise<any[]>((resolve) => cfg.lookup('api.example.com', {}, (...a: any[]) => resolve(a)));
    expect(answer).toEqual([null, PUBLIC_V4, 4]);
  });

  it('refuses plain http and private targets before any request', async () => {
    const { d } = dialer({ 'api.example.com': [[v4(PUBLIC_V4)]], 'in.example.com': [[v4('10.0.0.1')]] });
    await expect(d.fetch()('http://api.example.com/')).rejects.toBeInstanceOf(SafeDialError);
    await expect(d.fetch()('https://in.example.com/')).rejects.toBeInstanceOf(SafeDialError);
    expect(request).not.toHaveBeenCalled();
  });

  it('without tls options keeps the default agent (the callers before the Couchbase source)', async () => {
    const { d } = dialer({ 'api.example.com': [[v4(PUBLIC_V4)]] });
    request.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: new ArrayBuffer(0) });
    await d.fetch()('https://api.example.com/v1/x');
    expect(request.mock.calls[0][0].httpsAgent).toBeUndefined();
  });

  it('with tls options verifies the certificate against the URL name, adds the CA, and keeps the pinned lookup', async () => {
    const { d } = dialer({ 'cb.example.com': [[v4(PUBLIC_V4)]], 'in.example.com': [[v4('10.0.0.1')]] });
    request.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: new ArrayBuffer(0) });
    const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
    const f = d.fetch({ tls: { ca: [pem] }, maxResponseBytes: 1024 });
    await f('https://cb.example.com:18093/query/service', { method: 'POST' });
    const cfg = request.mock.calls[0][0];
    const agent = cfg.httpsAgent;
    expect(agent).toBeDefined();
    expect(agent.options.rejectUnauthorized).toBe(true);
    expect(agent.options.servername).toBe('cb.example.com');
    expect(agent.options.minVersion).toBe('TLSv1.2');
    expect(agent.options.ca).toContain(pem);
    expect(typeof agent.options.checkServerIdentity).toBe('function');
    expect(cfg.maxContentLength).toBe(1024);
    expect(cfg.maxRedirects).toBe(0);
    const answer = await new Promise<any[]>((resolve) => cfg.lookup('cb.example.com', {}, (...a: any[]) => resolve(a)));
    expect(answer).toEqual([null, PUBLIC_V4, 4]);
    // The same checks as without tls: plain http and private targets never reach a request.
    await expect(f('http://cb.example.com:18093/query/service')).rejects.toBeInstanceOf(SafeDialError);
    await expect(f('https://in.example.com:18093/query/service')).rejects.toBeInstanceOf(SafeDialError);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('with the trust-the-certificate opt-in: encrypted, not verified, and reported', async () => {
    const { d, warn } = dialer({ 'cb.example.com': [[v4(PUBLIC_V4)]] });
    request.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: new ArrayBuffer(0) });
    await d.fetch({ tls: { trustCertificate: true } })('https://cb.example.com:18093/query/service');
    expect(request.mock.calls[0][0].httpsAgent.options.rejectUnauthorized).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/certificate not verified/));
  });
});

describe('MIGRATION_SAFE_DIAL', () => {
  it('is on unless set to off', () => {
    expect(safeDialEnabled({})).toBe(true);
    expect(safeDialEnabled({ MIGRATION_SAFE_DIAL: 'on' })).toBe(true);
    expect(safeDialEnabled({ MIGRATION_SAFE_DIAL: 'OFF' })).toBe(false);
  });
});

describe('public resolver for the MongoDB and PostgreSQL sources (MIGRATION_DNS_SERVERS)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dnsPromises = require('dns/promises');

  afterEach(() => jest.restoreAllMocks());

  it('asks the configured servers, default Cloudflare and Google, never the system lookup', async () => {
    expect(dnsServersFrom({})).toEqual(['1.1.1.1', '8.8.8.8']);
    expect(dnsServersFrom({ MIGRATION_DNS_SERVERS: ' 9.9.9.9 , 149.112.112.112 ' })).toEqual(['9.9.9.9', '149.112.112.112']);
    const setServers = jest.spyOn(dnsPromises.Resolver.prototype, 'setServers');
    const v4 = jest.spyOn(dnsPromises.Resolver.prototype, 'resolve4').mockResolvedValue(['93.184.216.34'] as never);
    jest.spyOn(dnsPromises.Resolver.prototype, 'resolve6').mockRejectedValue(Object.assign(new Error('no'), { code: 'ENODATA' }) as never);
    const lookup = jest.spyOn(dnsPromises, 'lookup');
    const dialer = new SafeDialer({ publicDns: publicDns({ MIGRATION_DNS_SERVERS: '9.9.9.9' }), denyCidrs: '' });
    expect(setServers).toHaveBeenCalledWith(['9.9.9.9']);
    await expect(dialer.check('db.example.com', 27017)).resolves.toMatchObject({ address: '93.184.216.34' });
    expect(v4).toHaveBeenCalledWith('db.example.com');
    expect(lookup).not.toHaveBeenCalled();
    expect(dialer.recordDns()).not.toBeNull();
  });

  it('a server list that is not valid resolves nothing', async () => {
    const dns = publicDns({ MIGRATION_DNS_SERVERS: 'not an address' });
    await expect(dns.resolve('db.example.com')).rejects.toMatchObject({ code: 'misconfigured' });
    await expect(dns.resolveSrv('_mongodb._tcp.db.example.com')).rejects.toMatchObject({ code: 'misconfigured' });
  });

  it.each([['mongo'], ['api.basefyio-app.svc'], ['pg-rw.basefyio-data.svc.cluster.local'], ['redis.svc.example'], ['x.cluster.local']])(
    'refuses the cluster name %s before any lookup',
    async (host) => {
      const resolve = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
      const dialer = new SafeDialer({ publicDns: { resolve, resolveSrv: jest.fn(), resolveTxt: jest.fn() }, denyCidrs: '' });
      await expect(dialer.check(host, 27017)).rejects.toMatchObject({ code: 'not_allowed' });
      expect(() => dialer.assertLookupName(host)).toThrow(SafeDialError);
      expect(resolve).not.toHaveBeenCalled();
      expect(isClusterInternalName(host)).toBe(true);
    },
  );

  it('the other callers keep the system resolver and the old name rule', async () => {
    const resolve = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const dialer = new SafeDialer({ resolve, denyCidrs: '' });
    expect(dialer.recordDns()).toBeNull();
    await expect(dialer.check('redis.svc.example', 27017)).resolves.toMatchObject({ address: '93.184.216.34' });
    expect(resolve).toHaveBeenCalledWith('redis.svc.example');
    expect(isClusterInternalName('db.example.com')).toBe(false);
    expect(isClusterInternalName('93.184.216.34')).toBe(false);
  });
});
