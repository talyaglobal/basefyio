jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));

import { BadRequestException, GoneException, HttpException, NotFoundException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  ACCOUNT_EXPORT_BUCKET,
  ACCOUNT_EXPORT_TTL_MS,
  ACCOUNT_EXPORT_WINDOW_S,
  AccountExportService,
  REAUTH_MAX_ATTEMPTS,
} from './account-export.service';

const ME = 'user-me';
const OTHER = 'user-other';

/** Redis with the commands the service uses: SET with EX/NX, GET, DEL, PTTL, and COUNT_HIT via EVAL. */
function fakeRedis() {
  const store = new Map<string, { v: string; exp: number | null }>();
  let now = Date.now();
  const live = (k: string) => {
    const e = store.get(k);
    if (e && e.exp !== null && e.exp <= now) store.delete(k);
    return store.get(k);
  };
  const kv = {
    get: jest.fn(async (k: string) => live(k)?.v ?? null),
    set: jest.fn(async (k: string, v: string, ...args: any[]) => {
      const ex = args.indexOf('EX');
      const nx = args.includes('NX');
      if (nx && live(k)) return null;
      store.set(k, { v, exp: ex >= 0 ? now + Number(args[ex + 1]) * 1000 : null });
      return 'OK';
    }),
    del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
    pttl: jest.fn(async (k: string) => {
      const e = live(k);
      if (!e) return -2;
      return e.exp === null ? -1 : e.exp - now;
    }),
    eval: jest.fn(async (_script: string, _n: number, k: string, ttl: string) => {
      const e = live(k);
      const n = (e ? Number(e.v) : 0) + 1;
      store.set(k, { v: String(n), exp: e?.exp ?? now + Number(ttl) * 1000 });
      return n;
    }),
  };
  return {
    store,
    kv,
    advance: (ms: number) => (now += ms),
    service: { getDurableClient: () => kv, getClient: () => kv },
  };
}

function fakeJob(id: string, userId: string, state: string, returnvalue?: any) {
  return { id, data: { userId, requestedAt: '2026-12-21T10:00:00.000Z' }, returnvalue, getState: async () => state };
}

function build(o: { method?: 'password' | 'email_code'; mfa?: boolean; passwordOk?: boolean } = {}) {
  const audits: any[] = [];
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === ME || where.id === OTHER
          ? { email: `${where.id}@example.com`, firstName: 'Me', role: 'USER', mfaEnrolledAt: o.mfa ? new Date() : null }
          : null,
      ),
    },
    auditLog: { create: jest.fn(async ({ data }: any) => (audits.push(data), { id: 'row' })) },
  };
  const redis = fakeRedis();
  const jobs = new Map<string, any>();
  const queue = {
    add: jest.fn(async (_name: string, data: any, opts: any) => {
      const job = fakeJob(opts.jobId, data.userId, 'waiting');
      jobs.set(opts.jobId, job);
      return job;
    }),
    getJob: jest.fn(async (id: string) => jobs.get(id)),
  };
  const storage = {
    getPlatformObject: jest.fn(async () => ({ stream: { on: jest.fn(), pipe: jest.fn() }, stat: { size: 10 } })),
    ensurePlatformBucket: jest.fn(async () => undefined),
    listPlatformObjects: jest.fn(async () => [] as any[]),
    removePlatformObject: jest.fn(async () => undefined),
  };
  const email = { sendAccountExportCode: jest.fn(async () => undefined) };
  const keycloak = {
    getPlatformUserSignInMethodsById: jest.fn(async () =>
      o.method === 'email_code'
        ? { signOnMethod: 'google', authProvider: 'google', linkedProviders: ['google'], hasPasswordAuth: false }
        : { signOnMethod: 'local', authProvider: 'local', linkedProviders: [], hasPasswordAuth: true },
    ),
  };
  const http = {
    post: jest.fn((url: string, _body?: unknown) =>
      url.endsWith('/logout')
        ? of({ data: {} })
        : o.passwordOk === false
          ? throwError(() => ({ response: { status: 401, data: { error: 'invalid_grant' } } }))
          : of({ data: { access_token: 'a', refresh_token: 'r' } }),
    ),
  };
  const config = { get: (k: string) => ({ 'keycloak.url': 'http://kc', 'keycloak.adminClientId': 'admin-cli' } as any)[k] };
  const svc = new AccountExportService(
    prisma as any,
    redis.service as any,
    storage as any,
    email as any,
    keycloak as any,
    http as any,
    config as any,
    queue as any,
  );
  return { svc, prisma, redis, queue, jobs, storage, email, http, audits };
}

describe('AccountExportService', () => {
  describe('request', () => {
    it('re-authenticates, starts one job with an unguessable id bound to the caller, and audits it', async () => {
      const t = build();
      const res = await t.svc.request(ME, { password: 'pw' }, 'trace-1');
      expect(res.state).toBe('queued');
      expect(res.id).toMatch(/^ax_[0-9a-f]{32}$/);
      const [, data, opts] = t.queue.add.mock.calls[0];
      expect(data.userId).toBe(ME);
      expect(opts.jobId).toBe(res.id);
      // The password grant, then the logout of the session it opened.
      expect(t.http.post.mock.calls[0][0]).toBe('http://kc/realms/master/protocol/openid-connect/token');
      expect(String(t.http.post.mock.calls[0][1])).toContain('username=user-me%40example.com');
      expect(t.http.post.mock.calls[1][0]).toMatch(/\/logout$/);
      expect(t.audits).toEqual([
        expect.objectContaining({ actorUserId: ME, action: 'account.export.requested', resourceId: res.id, traceId: 'trace-1' }),
      ]);
    });

    it('refuses a second request within 24 hours with 429 and allows one after', async () => {
      const t = build();
      await t.svc.request(ME, { password: 'pw' });
      const err = await t.svc.request(ME, { password: 'pw' }).catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(429);
      expect(err.getResponse()).toMatchObject({ code: 'EXPORT_RATE_LIMITED' });
      // Refused before any sign-in at the identity server.
      expect(t.http.post).toHaveBeenCalledTimes(2);
      expect(t.queue.add).toHaveBeenCalledTimes(1);

      // Another user is not limited by mine.
      await expect(t.svc.request(OTHER, { password: 'pw' })).resolves.toMatchObject({ state: 'queued' });

      t.redis.advance(ACCOUNT_EXPORT_WINDOW_S * 1000 + 1);
      await expect(t.svc.request(ME, { password: 'pw' })).resolves.toMatchObject({ state: 'queued' });
    });

    it('two requests at once start one export (SET NX)', async () => {
      const t = build();
      const results = await Promise.allSettled([t.svc.request(ME, { password: 'pw' }), t.svc.request(ME, { password: 'pw' })]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(t.queue.add).toHaveBeenCalledTimes(1);
    });

    it('a wrong password is a 400 (not 401) and does not use up the daily export', async () => {
      const t = build({ passwordOk: false });
      const err = await t.svc.request(ME, { password: 'bad' }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'REAUTH_FAILED' });
      expect(t.queue.add).not.toHaveBeenCalled();
      expect(await t.redis.kv.get(`account-export:rl:${ME}`)).toBeNull();
    });

    it('asks for the password, and for the authenticator code when two-factor is on', async () => {
      await expect(build().svc.request(ME, {})).rejects.toMatchObject({ response: { code: 'REAUTH_PASSWORD_REQUIRED' } });
      const t = build({ mfa: true });
      await expect(t.svc.request(ME, { password: 'pw' })).rejects.toMatchObject({ response: { code: 'REAUTH_CODE_REQUIRED' } });
      await t.svc.request(ME, { password: 'pw', code: '123456' });
      expect(String(t.http.post.mock.calls[0][1])).toContain('totp=123456');
    });

    it('stops re-authentication attempts after the limit', async () => {
      const t = build({ passwordOk: false });
      for (let i = 0; i < REAUTH_MAX_ATTEMPTS; i++) {
        await expect(t.svc.request(ME, { password: 'bad' })).rejects.toBeInstanceOf(BadRequestException);
      }
      const err = await t.svc.request(ME, { password: 'bad' }).catch((e) => e);
      expect(err.getStatus()).toBe(429);
    });

    it('accounts without a password confirm with a single-use mailed code', async () => {
      const t = build({ method: 'email_code' });
      await expect(t.svc.request(ME, {})).rejects.toMatchObject({ response: { code: 'REAUTH_EMAIL_CODE_REQUIRED' } });
      await t.svc.sendEmailCode(ME);
      const code = (t.email.sendAccountExportCode.mock.calls[0] as any[])[2] as string;
      expect(code).toMatch(/^\d{6}$/);
      // Only a hash is stored.
      expect(JSON.stringify([...t.redis.store.values()])).not.toContain(`"${code}"`);
      const wrong = code === '000000' ? '111111' : '000000';
      await expect(t.svc.request(ME, { emailCode: wrong })).rejects.toMatchObject({ response: { code: 'REAUTH_FAILED' } });
      await expect(t.svc.request(ME, { emailCode: code })).resolves.toMatchObject({ state: 'queued' });
      expect(t.http.post).not.toHaveBeenCalled();
    });
  });

  describe('ownership', () => {
    it("another user's export, an unknown id and a malformed id are the same 404", async () => {
      const t = build();
      const { id } = await t.svc.request(ME, { password: 'pw' });
      await expect(t.svc.status(ME, id)).resolves.toMatchObject({ id, state: 'queued' });
      await expect(t.svc.status(OTHER, id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(t.svc.download(OTHER, id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(t.svc.status(ME, 'ax_' + '0'.repeat(32))).rejects.toBeInstanceOf(NotFoundException);
      await expect(t.svc.status(ME, '1')).rejects.toBeInstanceOf(NotFoundException);
      expect(t.queue.getJob).not.toHaveBeenCalledWith('1');
      expect(t.storage.getPlatformObject).not.toHaveBeenCalled();
    });
  });

  describe('download and expiry', () => {
    const readyAt = Date.parse('2026-12-21T10:00:00Z');
    const result = {
      bucket: ACCOUNT_EXPORT_BUCKET,
      objectKey: `${ME}/ax_${'a'.repeat(32)}.zip`,
      filename: 'basefyio-account-data-2026-12-21.zip',
      size: 10,
      readyAt: new Date(readyAt).toISOString(),
      expiresAt: new Date(readyAt + ACCOUNT_EXPORT_TTL_MS).toISOString(),
    };
    const id = `ax_${'a'.repeat(32)}`;

    it('streams a ready export to its owner and writes an audit row', async () => {
      const t = build();
      t.jobs.set(id, fakeJob(id, ME, 'completed', result));
      await expect(t.svc.status(ME, id, readyAt + 1000)).resolves.toMatchObject({ state: 'ready', expiresAt: result.expiresAt });
      const file = await t.svc.download(ME, id, 'trace-2', readyAt + 1000);
      expect(file.filename).toBe(result.filename);
      expect(t.storage.getPlatformObject).toHaveBeenCalledWith(ACCOUNT_EXPORT_BUCKET, result.objectKey);
      expect(t.audits).toEqual([expect.objectContaining({ action: 'account.export.downloaded', actorUserId: ME, resourceId: id })]);
    });

    it('after 7 days the export is expired: status says so and the download is 410', async () => {
      const t = build();
      t.jobs.set(id, fakeJob(id, ME, 'completed', result));
      const later = readyAt + ACCOUNT_EXPORT_TTL_MS;
      await expect(t.svc.status(ME, id, later)).resolves.toMatchObject({ state: 'expired' });
      await expect(t.svc.download(ME, id, undefined, later)).rejects.toBeInstanceOf(GoneException);
      expect(t.storage.getPlatformObject).not.toHaveBeenCalled();
    });

    it('a file already swept is 410, not 500', async () => {
      const t = build();
      t.jobs.set(id, fakeJob(id, ME, 'completed', result));
      t.storage.getPlatformObject.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'NoSuchKey' }));
      await expect(t.svc.download(ME, id, undefined, readyAt + 1000)).rejects.toBeInstanceOf(GoneException);
    });

    it('an export still running cannot be downloaded', async () => {
      const t = build();
      t.jobs.set(id, fakeJob(id, ME, 'active'));
      await expect(t.svc.status(ME, id)).resolves.toMatchObject({ state: 'running' });
      await expect(t.svc.download(ME, id)).rejects.toMatchObject({ response: { code: 'EXPORT_NOT_READY' } });
    });

    it('the hourly sweep deletes archives older than 7 days and keeps newer ones', async () => {
      const t = build();
      const now = Date.parse('2026-12-28T12:00:00Z');
      t.storage.listPlatformObjects.mockResolvedValueOnce([
        { name: 'old.zip', size: 1, lastModified: new Date(now - ACCOUNT_EXPORT_TTL_MS - 1) },
        { name: 'new.zip', size: 1, lastModified: new Date(now - 60_000) },
      ]);
      await expect(t.svc.cleanupExpired(now)).resolves.toBe(1);
      expect(t.storage.removePlatformObject).toHaveBeenCalledWith(ACCOUNT_EXPORT_BUCKET, 'old.zip');
      expect(t.storage.removePlatformObject).toHaveBeenCalledTimes(1);
    });
  });

  it('a failed export lifts the limit only for that export', async () => {
    const t = build();
    const { id } = await t.svc.request(ME, { password: 'pw' });
    await t.svc.releaseRateLimit(ME, 'ax_' + 'f'.repeat(32));
    expect(await t.redis.kv.get(`account-export:rl:${ME}`)).toBe(id);
    await t.svc.releaseRateLimit(ME, id);
    expect(await t.redis.kv.get(`account-export:rl:${ME}`)).toBeNull();
  });
});
