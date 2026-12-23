import { of } from 'rxjs';
import { HttpCallerAdapter } from './http-caller.adapter';

describe('http_caller blocks internal targets (SEC-1218-11)', () => {
  const http: any = { request: jest.fn() };
  const adapter = new HttpCallerAdapter(http);
  const ctx: any = { runId: 'r1' };

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://api.basefyio-app.svc.cluster.local/',
    'http://api/',
    'http://localhost:3000/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://2130706433/',
    'http://10.0.0.5/',
    'http://[::ffff:169.254.169.254]/',
    'ftp://example.com/',
  ])('refuses %s without sending a request', async (url) => {
    http.request.mockClear();
    const res = await adapter.execute({ url }, ctx);
    expect((res.output as any).error).toBeTruthy();
    expect(http.request).not.toHaveBeenCalled();
  });

  it('calls a public address pinned to the checked address, never following a redirect or a proxy', async () => {
    http.request.mockReset();
    http.request.mockReturnValue(of({ status: 200, data: 'ok' }));
    const res = await adapter.execute({ url: 'https://93.184.215.14/path', headers: { 'X-Test': '1' } }, ctx);
    expect(res.output).toEqual({ status: 200, body: 'ok' });
    const cfg = http.request.mock.calls[0][0];
    expect(cfg.maxRedirects).toBe(0);
    expect(cfg.proxy).toBe(false);
    // Whatever name the client asks the lookup for, it answers with the address that was checked.
    const answer = await new Promise<string>((done) => cfg.lookup('evil.example', {}, (_e: unknown, a: string) => done(a)));
    expect(answer).toBe('93.184.215.14');
  });
});
