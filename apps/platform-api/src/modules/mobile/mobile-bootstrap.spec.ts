import request from 'supertest';
import { AuthService } from '../auth/auth.service';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { TeamsService } from '../teams/teams.service';
import { IOS, Harness, accessToken, mobileApp } from '../../../test/mobile-harness';
import { MobileBootstrapController } from './mobile-bootstrap.controller';
import { MobileBootstrapService } from './mobile-bootstrap.service';
import { MobileDevicesService } from './mobile-devices.service';

const account = { id: 'u1', email: 'ada@example.test', firstName: 'Ada', lastName: null, locale: 'tr', role: 'USER' };
const auth = { ensureUserProfile: jest.fn(async () => account) };
const teams = {
  findAllForUser: jest.fn(async () => [{ id: 't1', name: 'Team', role: 'OWNER', slug: 'team', plan: { priceMonthly: 100 } }]),
};
const devices = { seen: jest.fn(async () => undefined) };
const flags = { forUser: jest.fn(async () => ({ edge_functions: true, nav_v2: false })) };

const start = (config?: Record<string, unknown>, limit?: number) =>
  mobileApp({
    controllers: [MobileBootstrapController],
    providers: [
      MobileBootstrapService,
      { provide: AuthService, useValue: auth },
      { provide: TeamsService, useValue: teams },
      { provide: MobileDevicesService, useValue: devices },
      { provide: FeatureFlagsService, useValue: flags },
    ],
    config,
    limit,
  });

const get = (h: Harness, token?: string, client: string | null = IOS, ip = '203.0.113.7') => {
  const r = request(h.app.getHttpServer()).get('/api/mobile/v1/bootstrap').set('X-Forwarded-For', ip);
  if (client) r.set('X-Basefyio-Client', client);
  if (token) r.set('Authorization', `Bearer ${token}`);
  return r;
};

describe('GET /api/mobile/v1/bootstrap', () => {
  let h: Harness;
  afterEach(() => h.close());

  it('returns the supported versions, flags, the user and their teams, and nothing else', async () => {
    h = await start({ 'mobile.minVersionIos': '1.1.0' });
    const res = await get(h, accessToken('u1')).expect(200);
    expect(res.body).toEqual({
      minimumVersions: { ios: '1.1.0', android: '0.0.0' },
      features: { edge_functions: true, nav_v2: false },
      user: { id: 'u1', email: 'ada@example.test', name: 'Ada', locale: 'tr', isRoot: false },
      teams: [{ id: 't1', name: 'Team', role: 'OWNER' }],
    });
    expect(teams.findAllForUser).toHaveBeenCalledWith('u1');
    expect(devices.seen).toHaveBeenCalledWith('u1', 'sid-u1', '1.2.0');
  });

  it('switched off: 404 as for an unknown route, whatever the request carries', async () => {
    h = await start({ 'mobile.apiEnabled': undefined });
    for (const res of [await get(h, accessToken('u1')), await get(h, undefined, null)]) {
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Cannot GET /api/mobile/v1/bootstrap');
    }
  });

  it('without a session: 401 with a code; an API token: 403 as on the web routes', async () => {
    h = await start();
    for (const token of [undefined, accessToken('u1', { forged: true }), accessToken('u1', { expired: true })]) {
      const res = await get(h, token).expect(401);
      expect(res.body.code).toBe('unauthorized');
    }
    const pat = await get(h, `bf_pat_${'a'.repeat(40)}`).expect(403);
    expect(pat.body.code).toBe('forbidden');
  });

  it.each([null, 'nonsense', 'ios/1.0 (1)'])('client header %p: 400 client_header_required', async (header) => {
    h = await start();
    const res = await get(h, accessToken('u1'), header).expect(400);
    expect(res.body.code).toBe('client_header_required');
  });

  it('an app below the minimum gets 426 with the minimum, signed in or not; the other platform is not affected', async () => {
    h = await start({ 'mobile.minVersionIos': '1.10.0' });
    for (const token of [undefined, accessToken('u1')]) {
      const res = await get(h, token, 'ios/1.9.9 (90)').expect(426);
      expect(res.body).toMatchObject({ code: 'upgrade_required', details: { platform: 'ios', minimumVersion: '1.10.0' } });
    }
    await get(h, accessToken('u1'), 'ios/1.10.0 (91)').expect(200);
    await get(h, accessToken('u1'), 'android/1.0.0 (1)').expect(200);
  });

  it('a minimum that is not a version is ignored instead of locking every app out', async () => {
    h = await start({ 'mobile.minVersionIos': 'latest' });
    await get(h, accessToken('u1')).expect(200);
  });
});
