/**
 * Second-factor codes under simultaneous requests, through the real Prisma client and PostgreSQL. Runs only
 * with MIGRATION_PG_TEST_URL set to a throwaway server (the test lab and CI set it).
 */
process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { PrismaClient } from '@prisma/client';
import { totpCode, totpStep } from '../../common/crypto/totp';
import { freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { ProjectMfaService } from './project-mfa.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('ProjectMfaService on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let prisma: PrismaClient;
  let svc: ProjectMfaService;
  let now = 1_700_000_000_000;

  beforeAll(async () => {
    db = await freshDatabase(url!, 'project_mfa_test');
    // The model's table without its foreign key, so no project row is needed.
    await db.pool.query(`CREATE TABLE project_user_mfa (
      id text PRIMARY KEY, project_id text NOT NULL, keycloak_user_id text NOT NULL,
      totp_secret_enc text, pending_secret_enc text, pending_created_at timestamp(3),
      verified_at timestamp(3), last_used_step integer, last_used_at timestamp(3),
      recovery_code_hashes text[] DEFAULT ARRAY[]::text[], enrollment_required_at timestamp(3),
      created_at timestamp(3) NOT NULL DEFAULT now(), updated_at timestamp(3) NOT NULL,
      UNIQUE (project_id, keycloak_user_id))`);
    prisma = new PrismaClient({ datasources: { db: { url: db.url } } });
    const store = new Map<string, string>();
    const redis = {
      set: async (k: string, v: string) => void store.set(k, v),
      get: async (k: string) => store.get(k) ?? null,
      del: async (k: string) => void store.delete(k),
      getdel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
      hit: async (k: string) => {
        const n = Number(store.get(k) ?? 0) + 1;
        store.set(k, String(n));
        return n;
      },
    };
    svc = new ProjectMfaService(prisma as any, redis as any, { get: () => undefined } as any);
    jest.spyOn(svc as any, 'now').mockImplementation(() => now);
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  const tokens = { accessToken: 'a', refreshToken: 'r', expiresIn: 1, tokenType: 'Bearer' };
  const signIn = async (input: { code?: string; recoveryCode?: string }) => {
    const c = await svc.createChallenge('p1', 'realm', 'u1', tokens, 'verify');
    return svc.verifyChallenge('p1', c.challengeId, input);
  };

  it('signs in with each new code, and with one code only once', async () => {
    const { secret } = await svc.beginEnrollment('p1', 'u1', { issuer: 'Shop', account: 'a' });
    const code = () => totpCode(secret, totpStep(now));
    const { recoveryCodes } = await svc.confirmEnrollment('p1', 'u1', code());

    for (let i = 0; i < 5; i++) {
      now += 30_000;
      const results = await Promise.allSettled(Array.from({ length: 4 }, () => signIn({ code: code() })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    }

    // Down to the last recovery code, which leaves an empty list behind.
    for (const recoveryCode of recoveryCodes) {
      const results = await Promise.allSettled(Array.from({ length: 3 }, () => signIn({ recoveryCode })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    }
    expect((await svc.status('p1', 'u1')).recoveryCodesLeft).toBe(0);

    now += 30_000;
    await expect(signIn({ code: code() })).resolves.toMatchObject({ accessToken: 'a' });
    now += 30_000;
    expect((await svc.regenerateRecoveryCodes('p1', 'u1', code())).recoveryCodes).toHaveLength(8);
    expect((await svc.status('p1', 'u1')).recoveryCodesLeft).toBe(8);
  });
});
