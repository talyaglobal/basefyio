/**
 * The global rate limit counts by client IP everywhere, except under /api/mobile/v1, where a verified session
 * has a bucket of its own (mobile carriers share IPs). Real tokens, real guard, over HTTP.
 */
import { Controller, Get } from '@nestjs/common';
import request from 'supertest';
import { Harness, accessToken, mobileApp } from '../../../test/mobile-harness';

@Controller()
class RoutesController {
  @Get('mobile/v1/things')
  mobile() {
    return {};
  }

  @Get('mobile/v10/things')
  lookalike() {
    return {};
  }

  @Get('projects')
  web() {
    return {};
  }
}

const start = (config?: Record<string, unknown>) =>
  mobileApp({ controllers: [RoutesController], providers: [], config, limit: 2 });

describe('ProxyThrottlerGuard', () => {
  let h: Harness;
  afterEach(() => h.close());

  const statuses = async (path: string, calls: Array<{ token?: string; ip?: string }>) => {
    const out: number[] = [];
    for (const { token, ip } of calls) {
      const r = request(h.app.getHttpServer()).get(path).set('X-Forwarded-For', ip ?? '203.0.113.7');
      if (token) r.set('Authorization', `Bearer ${token}`);
      out.push((await r).status);
    }
    return out;
  };
  const [a, b] = [accessToken('user-a'), accessToken('user-b')];

  it('mobile: two users behind one IP do not share a bucket, and one user keeps theirs across IPs', async () => {
    h = await start();
    expect(await statuses('/api/mobile/v1/things', [{ token: a }, { token: a }, { token: b }, { token: b }])).toEqual([200, 200, 200, 200]);
    expect(await statuses('/api/mobile/v1/things', [{ token: a, ip: '198.51.100.9' }])).toEqual([429]);
  });

  it('mobile: no token, a forged one and an expired one count by IP', async () => {
    h = await start();
    const calls = [{}, { token: accessToken('user-a', { forged: true }) }, { token: accessToken('user-c', { expired: true }) }];
    expect(await statuses('/api/mobile/v1/things', calls)).toEqual([200, 200, 429]);
    // The real user is not affected by requests forged in their name.
    expect(await statuses('/api/mobile/v1/things', [{ token: a }])).toEqual([200]);
  });

  it.each(['/api/projects', '/api/mobile/v10/things'])('%s: counted by IP, whoever is signed in, and not refused', async (path) => {
    h = await start();
    const get = (token: string) => request(h.app.getHttpServer()).get(path).set('X-Forwarded-For', '203.0.113.7').set('Authorization', `Bearer ${token}`);
    expect((await get(a)).headers['x-ratelimit-remaining']).toBe('1');
    expect((await get(b)).headers['x-ratelimit-remaining']).toBe('0');
    expect((await get(a)).status).toBe(200);
  });

  it('mobile API switched off: by IP there too', async () => {
    h = await start({ 'mobile.apiEnabled': false });
    expect(await statuses('/api/mobile/v1/things', [{ token: a }, { token: b }, { token: a }])).toEqual([200, 200, 429]);
  });
});
