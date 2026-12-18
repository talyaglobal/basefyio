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
});
