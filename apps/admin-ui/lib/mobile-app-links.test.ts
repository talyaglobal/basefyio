import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as apple } from '@/app/.well-known/apple-app-site-association/route';
import { GET as android } from '@/app/.well-known/assetlinks.json/route';
import { middleware } from '@/middleware';

const FP = Array(32).fill('AB').join(':');
const FP2 = Array(32).fill('cd').join(':');
const APPLE_ID = 'ABCDE12345.com.basefyio.app';

afterEach(() => vi.unstubAllEnvs());

describe('/.well-known files of the mobile apps', () => {
  it('404 while unset or malformed', () => {
    expect(apple().status).toBe(404);
    expect(android().status).toBe(404);
    vi.stubEnv('MOBILE_IOS_APP_ID', 'com.basefyio.app');
    vi.stubEnv('MOBILE_ANDROID_PACKAGE', 'com.basefyio.app');
    expect(apple().status).toBe(404);
    expect(android().status).toBe(404);
    vi.stubEnv('MOBILE_ANDROID_CERT_SHA256', `${FP},nonsense`);
    expect(android().status).toBe(404);
  });

  it('JSON that claims /mobile-callback and no other path', async () => {
    vi.stubEnv('MOBILE_IOS_APP_ID', APPLE_ID);
    vi.stubEnv('MOBILE_ANDROID_PACKAGE', 'com.basefyio.app');
    vi.stubEnv('MOBILE_ANDROID_CERT_SHA256', `${FP}, ${FP2}`);

    const a = apple();
    expect([a.status, a.headers.get('content-type')]).toEqual([200, 'application/json']);
    const aasa = await a.json();
    expect(aasa.applinks.details).toHaveLength(1);
    expect(aasa.applinks.details[0].appIDs).toEqual([APPLE_ID]);
    expect(aasa.applinks.details[0].components.map((c: Record<string, string>) => c['/'])).toEqual(['/mobile-callback']);
    expect(aasa.webcredentials.apps).toEqual([APPLE_ID]);

    const b = android();
    expect([b.status, b.headers.get('content-type')]).toEqual([200, 'application/json']);
    const [link] = await b.json();
    expect(link.target).toEqual({
      namespace: 'android_app',
      package_name: 'com.basefyio.app',
      sha256_cert_fingerprints: [FP, FP2.toUpperCase()],
    });
    expect(link.relation_extensions['delegate_permission/common.handle_all_urls'].dynamic_app_link_components).toEqual([
      { '/': '/mobile-callback' },
    ]);
  });

  it.each(['app.basefyio.com', 'admin.basefyio.com', 'localhost:3000'])('the middleware neither redirects nor gates them on %s', (host) => {
    for (const path of [
      '/.well-known/apple-app-site-association',
      '/.well-known/assetlinks.json',
      '/mobile-callback?code=x',
      '/mobile-authorize?state=x',
    ]) {
      const req = new NextRequest(`https://${host}${path}`, { headers: { host, cookie: 'basefyio_force_password_change=1' } });
      const res = middleware(req);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
  });
});
