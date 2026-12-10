import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { lookup } from 'dns/promises';
import { FlowsService, MAX_HTTP_RESPONSE_BYTES, responsePreview } from './flows.service';
import { pinnedLookup, resolveSafeUrl } from './flow-url-guard';

jest.mock('dns/promises', () => ({ lookup: jest.fn() }));
const dnsLookup = lookup as unknown as jest.Mock;

/**
 * The http.request step connects to the address the SSRF guard checked: the name is resolved once, by
 * the guard, and the HTTP client is handed that address instead of resolving the name again.
 */
describe('flows: the request goes to the address the guard checked', () => {
  beforeEach(() => dnsLookup.mockReset());

  it('resolves the name once and returns the checked address', async () => {
    dnsLookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);
    await expect(resolveSafeUrl('https://hooks.example.com/x')).resolves.toEqual({ address: '93.184.216.34', family: 4 });
    expect(dnsLookup).toHaveBeenCalledTimes(1);
  });

  it('refuses a name when any of its addresses is private', async () => {
    dnsLookup.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    await expect(resolveSafeUrl('https://hooks.example.com/x')).rejects.toThrow('url host is not allowed');
  });

  it('answers every lookup with the pinned address, in both callback forms', () => {
    const pin = pinnedLookup({ address: '93.184.216.34', family: 4 });
    const single = jest.fn();
    pin('anything.example', { family: 0 }, single);
    expect(single).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    const all = jest.fn();
    pin('anything.example', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
  });

  describe('against a local server', () => {
    let server: Server;
    let port: number;
    let seen: IncomingMessage[];
    let answer: (res: import('http').ServerResponse) => void;

    beforeAll(async () => {
      server = createServer((req, res) => {
        seen.push(req);
        answer(res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
    beforeEach(() => {
      seen = [];
      answer = (res) => res.end('hello');
    });

    // The guard is a real module here; only its DNS answer is faked. A name that the guard resolved to
    // the address below is never looked up again, so the call reaches it even though the name itself
    // resolves nowhere. The address is the local test server, which the guard would refuse by itself,
    // so the guard's check is stubbed for this one URL to stand in for "a checked public address".
    function service() {
      const svc = new FlowsService({} as any, {} as any, {} as any, {} as any) as any;
      return svc;
    }
    const url = () => `http://pinned-host.invalid:${port}/hook`;

    async function run(action: Record<string, unknown>) {
      const guard = jest.requireActual('./flow-url-guard');
      const spy = jest
        .spyOn(guard, 'resolveSafeUrl')
        .mockResolvedValue({ address: '127.0.0.1', family: 4 });
      try {
        return await service().runAction({ type: 'http.request', method: 'GET', url: url(), ...action }, 'p1');
      } finally {
        spy.mockRestore();
      }
    }

    it('connects to the checked address and keeps the Host header of the URL', async () => {
      const r = await run({});
      expect(r).toMatchObject({ ok: true, status: 200, responseBody: 'hello' });
      expect(seen[0].headers.host).toBe(`pinned-host.invalid:${port}`);
      // The client never asked DNS for the name: only the guard may resolve it.
      expect(dnsLookup).not.toHaveBeenCalled();
    });

    it('ignores a proxy from the environment', async () => {
      const before = process.env.HTTP_PROXY;
      process.env.HTTP_PROXY = 'http://127.0.0.1:9';
      try {
        await expect(run({})).resolves.toMatchObject({ ok: true, status: 200 });
      } finally {
        if (before === undefined) delete process.env.HTTP_PROXY;
        else process.env.HTTP_PROXY = before;
      }
    });

    it('fails the step on a response larger than the cap instead of buffering it', async () => {
      answer = (res) => res.end('x'.repeat(MAX_HTTP_RESPONSE_BYTES + 1024));
      const r = await run({});
      expect(r.ok).toBe(false);
      expect(r.responseBody).toBeUndefined();
      expect(r.detail).toMatch(/maxContentLength/);
    });

    it('does not follow a redirect and fails the step', async () => {
      answer = (res) => {
        res.statusCode = 302;
        res.setHeader('Location', 'http://127.0.0.1:1/');
        res.end();
      };
      const r = await run({});
      expect(r).toMatchObject({ ok: false, status: 302 });
      expect(seen).toHaveLength(1);
    });
  });
});

describe('flows: response preview masks credentials (#165)', () => {
  it('masks token and password fields in a JSON answer', () => {
    const out = responsePreview(
      JSON.stringify({ access_token: 'abc.def.ghi-123', refresh_token: 'r-1', expires_in: 3600, user: { password: 'p@ss' } }),
    );
    expect(out).toBe('{"access_token":"***","refresh_token":"***","expires_in":3600,"user":{"password":"***"}}');
  });

  it('masks an escaped quote inside a secret value completely', () => {
    expect(responsePreview('{"client_secret":"a\\"bcdefgh"}')).toBe('{"client_secret":"***"}');
  });

  it('masks form-encoded and query values, Bearer and Basic values, JWTs and Set-Cookie lines', () => {
    const out = responsePreview(
      [
        'access_token=tok12345&token_type=bearer&scope=read',
        'Authorization: Bearer abcdefghijkl',
        'Set-Cookie: sid=xyz; HttpOnly',
        'basic Basic dXNlcjpwYXNzd29yZA==',
        'id eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl',
      ].join('\n'),
    )!;
    expect(out).not.toMatch(/tok12345|abcdefghijkl|xyz|dXNlcjpwYXNzd29yZA|eyJhbGciOi/);
    expect(out).toContain('scope=read');
  });

  it('masks values of secret request headers and body fields that the service echoes', () => {
    const out = responsePreview(
      'echo: k-live-123456 and hunter2-long and plain',
      { apikey: 'k-live-123456', 'X-Trace': 'plain' },
      { login: { pass_word: 'x', passwd: 'hunter2-long' } },
    );
    expect(out).toBe('echo: *** and *** and plain');
  });

  it('leaves an ordinary answer alone and cuts it to 2000 characters', () => {
    expect(responsePreview('{"ok":true,"count":3}')).toBe('{"ok":true,"count":3}');
    expect(responsePreview('y'.repeat(5000))).toHaveLength(2000);
  });
});
