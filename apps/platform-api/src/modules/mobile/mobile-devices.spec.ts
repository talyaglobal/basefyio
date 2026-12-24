import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { Harness, IOS, accessToken, mobileApp } from '../../../test/mobile-harness';
import type { MobileLogin } from '../auth/mobile-login.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { EmailService } from '../email/email.service';
import { MobileDevicesController } from './mobile-devices.controller';
import { MAX_DEVICES, MobileDevicesService } from './mobile-devices.service';

type Row = Record<string, any>;

/** The few Prisma calls the service makes, over an array. */
function deviceTable(rows: Row[]) {
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => (v && typeof v === 'object' && 'not' in v ? row[k] !== v.not : row[k] === v));
  return {
    findFirst: jest.fn(async ({ where }: any) => {
      const row = rows.find((r) => matches(r, where));
      return row ? { ...row } : null;
    }),
    findMany: jest.fn(async ({ where, skip = 0, take }: any) =>
      rows
        .filter((r) => matches(r, where))
        .sort((x, y) => y.lastSeenAt - x.lastSeenAt)
        .slice(skip, take && skip + take),
    ),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `new-${rows.length}`, pushToken: null, pushEnvironment: null, createdAt: new Date(0), ...data };
      rows.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id)!, data)),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  };
}

const row = (id: string, userId: string, over: Row = {}): Row => ({
  id,
  userId,
  platform: 'ios',
  name: `${id} phone`,
  model: null,
  osVersion: null,
  appVersion: '1.0.0',
  locale: null,
  timezone: null,
  pushToken: null,
  pushTokenHash: null,
  pushEnvironment: null,
  keycloakUserId: `kc-${userId}`,
  sessionId: `session-${id}`,
  lastSeenAt: new Date('2027-01-01T00:00:00Z'),
  revokedAt: null,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  ...over,
});

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

describe('/api/mobile/v1/devices', () => {
  let h: Harness;
  let rows: Row[];
  let keycloak: { endPlatformOfflineSession: jest.Mock };
  let service: MobileDevicesService;
  let email: { sendSignInNotification: jest.Mock };
  /** The account, as the notice reads it. */
  let account: Row | null;

  async function start(initial: Row[], config?: Record<string, unknown>) {
    rows = initial;
    keycloak = { endPlatformOfflineSession: jest.fn(async () => true) };
    email = { sendSignInNotification: jest.fn(async () => undefined) };
    account = { email: 'ada@example.test', firstName: 'Ada', lastName: null, notifySignIn: true, notifySignInNewDevice: true, locale: 'tr' };
    const prisma: Row = { device: deviceTable(rows), user: { findUnique: jest.fn(async () => account) } };
    prisma.$executeRaw = jest.fn(async () => 1);
    prisma.$transaction = async (fn: (tx: unknown) => unknown) => {
      const before = rows.map((r) => ({ ...r }));
      try {
        return await fn(prisma);
      } catch (err) {
        rows.splice(0, rows.length, ...before);
        throw err;
      }
    };
    h = await mobileApp({
      controllers: [MobileDevicesController],
      providers: [MobileDevicesService, { provide: KeycloakAdminService, useValue: keycloak }, { provide: EmailService, useValue: email }],
      prisma,
      config,
    });
    service = h.app.get(MobileDevicesService);
  }
  const call = (method: 'get' | 'put' | 'delete', path = '', user = 'u1') =>
    request(h.app.getHttpServer())
      [method](`/api/mobile/v1/devices${path}`)
      .set('X-Basefyio-Client', IOS)
      .set('Authorization', `Bearer ${accessToken(user)}`);
  const get = (id: string) => rows.find((r) => r.id === id)!;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await h.close();
    jest.restoreAllMocks();
  });

  it("lists the user's own signed-in devices, without push token or session id", async () => {
    await start([row('a', 'u1', { pushToken: 'secret-token' }), row('gone', 'u1', { revokedAt: new Date() }), row('b', 'u2')]);
    const res = await call('get').expect(200);
    expect(res.body).toEqual({
      devices: [
        {
          id: 'a',
          platform: 'ios',
          name: 'a phone',
          model: null,
          osVersion: null,
          appVersion: '1.0.0',
          pushEnabled: true,
          lastSeenAt: '2027-01-01T00:00:00.000Z',
          createdAt: '2027-01-01T00:00:00.000Z',
        },
      ],
    });
  });

  it('sets and removes the push token, and takes it from whoever used the app on that device before', async () => {
    await start([row('a', 'u1'), row('before', 'u2', { pushToken: 'tok', pushTokenHash: hash('tok'), pushEnvironment: 'production' })]);
    await call('put', '/a/push-token').send({ pushToken: 'tok', pushEnvironment: 'sandbox', locale: 'tr-TR' }).expect(204);
    expect(get('a')).toMatchObject({ pushToken: 'tok', pushTokenHash: hash('tok'), pushEnvironment: 'sandbox', locale: 'tr-TR', appVersion: '1.2.0' });
    expect(get('before')).toMatchObject({ pushToken: null, pushTokenHash: null, pushEnvironment: null });

    await call('put', '/a/push-token').send({ pushToken: null }).expect(204);
    expect(get('a')).toMatchObject({ pushToken: null, pushTokenHash: null, pushEnvironment: null, locale: 'tr-TR' });
  });

  it.each([[{}], [{ pushToken: '' }], [{ pushToken: 'a b' }], [{ pushToken: 'x'.repeat(4097) }], [{ pushToken: 'x', userId: 'u2' }]])(
    'refuses the push token body %#',
    async (body) => {
      await start([row('a', 'u1')]);
      const res = await call('put', '/a/push-token').send(body).expect(400);
      expect(res.body.code).toBe('validation_failed');
      expect(get('a').pushToken).toBeNull();
    },
  );

  it("someone else's, a signed-out and an unknown device are all 404, and nothing changes", async () => {
    await start([row('b', 'u2', { pushToken: 'theirs' }), row('gone', 'u1', { revokedAt: new Date() })]);
    for (const id of ['b', 'gone', 'nope']) {
      const put = await call('put', `/${id}/push-token`).send({ pushToken: 'theirs' }).expect(404);
      expect(put.body.code).toBe('device_not_found');
      const del = await call('delete', `/${id}`).expect(404);
      expect(del.body.code).toBe('device_not_found');
    }
    expect(get('b')).toMatchObject({ pushToken: 'theirs', revokedAt: null });
    expect(keycloak.endPlatformOfflineSession).not.toHaveBeenCalled();
  });

  it('signing a device out ends its session and removes its push token', async () => {
    await start([row('a', 'u1', { pushToken: 'tok' }), row('c', 'u1')]);
    const res = await call('delete', '/a').expect(200);
    expect(res.body).toEqual({ sessionEnded: true });
    expect(keycloak.endPlatformOfflineSession.mock.calls).toEqual([['kc-u1', 'session-a']]);
    expect(get('a')).toMatchObject({ pushToken: null, revokedAt: expect.any(Date) });
    expect(get('c').revokedAt).toBeNull();
  });

  it('Keycloak had ended the session already: the device is removed, and the answer says so', async () => {
    await start([row('a', 'u1')]);
    keycloak.endPlatformOfflineSession.mockResolvedValue(false);
    const res = await call('delete', '/a').expect(200);
    expect(res.body).toEqual({ sessionEnded: false });
    expect(get('a').revokedAt).toEqual(expect.any(Date));
  });

  it('a device that signs in again while it is being signed out stays', async () => {
    await start([row('a', 'u1')]);
    keycloak.endPlatformOfflineSession.mockImplementation(async () => {
      get('a').sessionId = 'newer';
      return true;
    });
    await call('delete', '/a').expect(200);
    expect(get('a')).toMatchObject({ sessionId: 'newer', revokedAt: null });
  });

  it('Keycloak does not answer: 503, and the device stays listed', async () => {
    await start([row('a', 'u1', { pushToken: 'tok' })]);
    keycloak.endPlatformOfflineSession.mockRejectedValue(new Error('ECONNREFUSED'));
    const res = await call('delete', '/a').expect(503);
    expect(res.body.code).toBe('unavailable');
    expect(get('a')).toMatchObject({ pushToken: 'tok', revokedAt: null });
  });

  it('needs a session, and answers 404 while switched off', async () => {
    await start([]);
    await request(h.app.getHttpServer()).get('/api/mobile/v1/devices').set('X-Basefyio-Client', IOS).expect(401);
    h.config['mobile.apiEnabled'] = false;
    for (const [method, path] of [['get', ''], ['put', '/a/push-token'], ['delete', '/a']] as const) {
      const res = await call(method, path).expect(404);
      expect(res.body.message).toBe(`Cannot ${method.toUpperCase()} /api/mobile/v1/devices${path}`);
    }
  });

  describe('at sign-in', () => {
    const login: MobileLogin = {
      userId: 'u1', keycloakUserId: 'kc-new', platform: 'ios', deviceName: 'New name', appVersion: '2.0.0', sessionId: 'fresh',
    };

    it('adds a device', async () => {
      await start([]);
      const { id } = await service.register(login, { model: 'iPhone18,1' });
      expect(get(id)).toMatchObject({ userId: 'u1', name: 'New name', model: 'iPhone18,1', keycloakUserId: 'kc-new', sessionId: 'fresh', revokedAt: null });
    });

    it('a known device keeps its entry, and its former session is ended', async () => {
      await start([row('a', 'u1')]);
      expect(await service.register(login, { id: 'a' })).toEqual({ id: 'a', isNew: false });
      expect(rows).toHaveLength(1);
      expect(get('a')).toMatchObject({ name: 'New name', keycloakUserId: 'kc-new', sessionId: 'fresh', revokedAt: null });
      expect(keycloak.endPlatformOfflineSession.mock.calls).toEqual([['kc-u1', 'session-a']]);
    });

    it('the former session cannot be ended: it stays listed under its id, and the sign-in gets an entry of its own', async () => {
      await start([row('a', 'u1')]);
      keycloak.endPlatformOfflineSession.mockRejectedValue(new Error('down'));
      const { id, isNew } = await service.register(login, { id: 'a' });
      expect(id).not.toBe('a');
      expect(isNew).toBe(false);
      expect(get('a')).toMatchObject({ sessionId: 'session-a', revokedAt: null });
      expect(get(id)).toMatchObject({ sessionId: 'fresh', revokedAt: null });
    });

    it('two sign-ins on one device at once: neither session is lost from the list', async () => {
      await start([row('a', 'u1')]);
      await Promise.all([service.register(login, { id: 'a' }), service.register({ ...login, sessionId: 'fresher' }, { id: 'a' })]);
      expect(rows.filter((r) => !r.revokedAt).map((r) => r.sessionId).sort()).toEqual(['fresh', 'fresher']);
    });

    it("someone else's device id is ignored", async () => {
      await start([row('b', 'u2')]);
      const { id } = await service.register(login, { id: 'b' });
      expect(id).not.toBe('b');
      expect(get('b')).toMatchObject({ userId: 'u2', name: 'b phone', sessionId: 'session-b' });
      expect(keycloak.endPlatformOfflineSession).not.toHaveBeenCalled();
    });

    it('a device that was signed out comes back under the same id', async () => {
      await start([row('a', 'u1', { revokedAt: new Date() })]);
      expect(await service.register(login, { id: 'a' })).toEqual({ id: 'a', isNew: false });
      expect(get('a').revokedAt).toBeNull();
      expect(keycloak.endPlatformOfflineSession).not.toHaveBeenCalled();
    });

    it(`past ${MAX_DEVICES} devices the longest unused ones are signed out`, async () => {
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      await start([
        row('oldest', 'u1', { lastSeenAt: day(1), pushToken: 'tok' }),
        ...Array.from({ length: MAX_DEVICES - 1 }, (_, i) => row(`d${i}`, 'u1', { lastSeenAt: day(2 + i) })),
        row('theirs', 'u2', { lastSeenAt: day(1) }),
      ]);
      const { id } = await service.register(login);
      await new Promise((r) => setTimeout(r, 20));
      expect(keycloak.endPlatformOfflineSession.mock.calls).toEqual([['kc-u1', 'session-oldest']]);
      expect(get('oldest')).toMatchObject({ revokedAt: expect.any(Date), pushToken: null });
      expect(get('theirs').revokedAt).toBeNull();
      expect((await call('get').expect(200)).body.devices).toHaveLength(MAX_DEVICES);
      expect(get(id).revokedAt).toBeNull();
    });
  });

  it('a device over the limit that cannot be signed out stays in the list, does not stop the others, and is tried again', async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    await start(Array.from({ length: MAX_DEVICES + 1 }, (_, i) => row(`d${i}`, 'u1', { lastSeenAt: day(1 + i) })));
    const login: MobileLogin = {
      userId: 'u1', keycloakUserId: 'kc-u1', platform: 'ios', deviceName: 'New', appVersion: '2.0.0', sessionId: 'fresh',
    };
    keycloak.endPlatformOfflineSession.mockImplementation(async (_user, session) => {
      if (session === 'session-d1') throw new Error('down');
      return true;
    });
    await service.register(login);
    await new Promise((r) => setTimeout(r, 20));
    expect(get('d0').revokedAt).toEqual(expect.any(Date));
    expect(get('d1').revokedAt).toBeNull();
    const listed = (await call('get').expect(200)).body.devices;
    expect(listed).toHaveLength(MAX_DEVICES + 1);
    expect(listed.at(-1).id).toBe('d1');

    keycloak.endPlatformOfflineSession.mockResolvedValue(true);
    await service.register({ ...login, sessionId: 'next' });
    await new Promise((r) => setTimeout(r, 20));
    expect((await call('get').expect(200)).body.devices).toHaveLength(MAX_DEVICES);
  });

  describe('the notice for a new device', () => {
    const login: MobileLogin = {
      userId: 'u1', keycloakUserId: 'kc-u1', platform: 'ios', deviceName: "Ada's iPhone", appVersion: '2.0.0', sessionId: 'fresh',
    };

    it('is the sign-in mail in the language of the account, and names the device', async () => {
      await start([]);
      await service.announce(login, '203.0.113.9');
      expect(email.sendSignInNotification.mock.calls).toEqual([
        ['ada@example.test', 'Ada', { ipAddress: '203.0.113.9', userAgent: "Ada's iPhone (iOS, basefyio 2.0.0)" }, { userLocale: 'tr' }],
      ]);
    });

    it.each([
      [true, false, 1],
      [false, true, 1],
      [false, false, 0],
    ])('every sign-in %s, new devices %s: %i mails', async (notifySignIn, notifySignInNewDevice, mails) => {
      await start([]);
      account = { ...account, notifySignIn, notifySignInNewDevice };
      await service.announce(login);
      expect(email.sendSignInNotification).toHaveBeenCalledTimes(mails);
    });

    it('never fails the sign-in', async () => {
      await start([]);
      email.sendSignInNotification.mockRejectedValue(new Error('no mail server'));
      await expect(service.announce(login)).resolves.toBeUndefined();
      account = null;
      await expect(service.announce(login)).resolves.toBeUndefined();
    });
  });

  it('an app start updates when the device was last seen and never fails on it', async () => {
    await start([row('a', 'u1'), row('b', 'u2', { sessionId: 'session-a' })]);
    await service.seen('u1', 'session-a', '1.1.0');
    expect(get('a').appVersion).toBe('1.1.0');
    expect(get('a').lastSeenAt).not.toEqual(new Date('2027-01-01T00:00:00Z'));
    expect(get('b').appVersion).toBe('1.0.0');
    (service as any).prisma.device.updateMany.mockRejectedValue(new Error('down'));
    await expect(service.seen('u1', 'session-a', '1.1.0')).resolves.toBeUndefined();
  });
});
