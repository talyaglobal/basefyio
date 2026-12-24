import { BadRequestException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { decryptRequired, resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { FunctionSecretsService, parseSecretEntries, validateSecretName } from './function-secrets.service';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';

const KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const VALUE = 'sk_live_TOP-SECRET-value-1234567890';

function setup(opts: { closed?: 'server' | 'kill_switch'; modules?: Record<string, unknown>; planFeatures?: Record<string, unknown> } = {}) {
  const prisma = fakePrisma({ modules: opts.modules, planFeatures: opts.planFeatures });
  const { config, flags } = gateDeps({ server: opts.closed === 'server', kill_switch: opts.closed === 'kill_switch' });
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  return { prisma, svc: new FunctionSecretsService(prisma, gates) };
}

/** Every string a test can observe: responses, errors and log lines. */
function expectNoPlaintext(observed: unknown) {
  const text = typeof observed === 'string' ? observed : JSON.stringify(observed, (_k, v) => (v instanceof Error ? { message: v.message, response: (v as any).response } : v));
  expect(text).not.toContain(VALUE);
  expect(text).not.toContain('TOP-SECRET');
}

describe('FunctionSecretsService', () => {
  const logLines: string[] = [];
  beforeAll(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logLines.push(args.map(String).join(' '));
      });
    }
  });
  beforeEach(() => {
    process.env.DB_CRED_ENC_KEY = KEY;
    resetFieldCryptoKeyCacheForTests();
  });
  afterEach(() => {
    expectNoPlaintext(logLines.join('\n'));
  });
  afterAll(() => {
    jest.restoreAllMocks();
    delete process.env.DB_CRED_ENC_KEY;
    resetFieldCryptoKeyCacheForTests();
  });

  it('stores the value encrypted, never in clear, and lists names and digests only', async () => {
    const { prisma, svc } = setup();
    const listed = await svc.upsert('proj-a', { secrets: [{ name: 'STRIPE_KEY', value: VALUE }] }, 'owner-a');
    expectNoPlaintext(listed);
    expect(listed).toEqual([{ name: 'STRIPE_KEY', digest: expect.stringMatching(/^[0-9a-f]{64}$/), createdAt: expect.any(Date), updatedAt: expect.any(Date) }]);
    expect(Object.keys(listed[0]).sort()).toEqual(['createdAt', 'digest', 'name', 'updatedAt']);

    const row = prisma.projectFunctionSecret.rows[0];
    expect(row.valueEnc.startsWith('enc:v1:')).toBe(true);
    expect(row.valueEnc).not.toContain(VALUE);
    expect(row.digest).not.toContain(VALUE);
    expect(decryptRequired(row.valueEnc)).toBe(VALUE);

    const again = await svc.list('proj-a', 'owner-a');
    expectNoPlaintext(again);
    expect(again.map((s) => s.name)).toEqual(['STRIPE_KEY']);
  });

  it('the audit row names the secret and never carries its value', async () => {
    const { prisma, svc } = setup();
    await svc.upsert('proj-a', { secrets: { STRIPE_KEY: VALUE } }, 'owner-a', 'token');
    expect(prisma.auditLog.rows).toHaveLength(1);
    expectNoPlaintext(prisma.auditLog.rows);
    expect(prisma.auditLog.rows[0].metadataJson).toEqual({ names: ['STRIPE_KEY'], via: 'token' });
  });

  it('the digest is keyed: not a plain sha256 of the value, and it changes when the value does', async () => {
    const { prisma, svc } = setup();
    await svc.upsert('proj-a', { secrets: { A: 'one' } }, 'owner-a');
    const first = prisma.projectFunctionSecret.rows[0].digest;
    const plain = require('crypto').createHash('sha256').update('one').digest('hex');
    expect(first).not.toBe(plain);
    await svc.upsert('proj-a', { secrets: { A: 'two' } }, 'owner-a');
    expect(prisma.projectFunctionSecret.rows[0].digest).not.toBe(first);
    expect(prisma.projectFunctionSecret.rows).toHaveLength(1);
  });

  it('a value that looks like ciphertext is still encrypted', async () => {
    const { prisma, svc } = setup();
    const tricky = 'enc:v1:not-really-ciphertext';
    await svc.upsert('proj-a', { secrets: { TRICKY: tricky } }, 'owner-a');
    const stored = prisma.projectFunctionSecret.rows[0].valueEnc;
    expect(stored).not.toBe(tricky);
    expect(decryptRequired(stored)).toBe(tricky);
  });

  it('refuses to store anything without an encryption key (503), and writes nothing', async () => {
    delete process.env.DB_CRED_ENC_KEY;
    resetFieldCryptoKeyCacheForTests();
    const { prisma, svc } = setup();
    const err = await svc.upsert('proj-a', { secrets: { STRIPE_KEY: VALUE } }, 'owner-a').catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.getResponse()).toMatchObject({ code: 'FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE', details: { secret: 'environment' } });
    expectNoPlaintext(err);
    expect(prisma.projectFunctionSecret.rows).toHaveLength(0);
    expect(prisma.projectFunctionSecret.upsert).not.toHaveBeenCalled();
  });

  it('validation errors never echo the value', async () => {
    const { svc } = setup();
    const huge = VALUE + 'x'.repeat(40 * 1024);
    for (const body of [
      { secrets: { STRIPE_KEY: huge } },
      { secrets: { lower_case: VALUE } },
      { secrets: { BASEFYIO_URL: VALUE } },
      { secrets: [{ name: 'A', value: VALUE }, { name: 'A', value: VALUE }] },
      { secrets: { A: { nested: VALUE } } },
    ]) {
      const err = await svc.upsert('proj-a', body, 'owner-a').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expectNoPlaintext(err);
    }
  });

  it('removes a secret; a missing one is 404', async () => {
    const { prisma, svc } = setup();
    await svc.upsert('proj-a', { secrets: { A: 'x' } }, 'owner-a');
    await expect(svc.remove('proj-a', 'A', 'owner-a')).resolves.toEqual({ deleted: true });
    expect(prisma.projectFunctionSecret.rows).toHaveLength(0);
    await expect(svc.remove('proj-a', 'A', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('access', () => {
    it('a member without the credentials permission can list but not change', async () => {
      const { svc } = setup();
      await svc.upsert('proj-a', { secrets: { A: 'x' } }, 'owner-a');
      await expect(svc.list('proj-a', 'member-a')).resolves.toHaveLength(1);
      await expect(svc.upsert('proj-a', { secrets: { B: 'y' } }, 'member-a')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.remove('proj-a', 'A', 'member-a')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('cross-project: no verb reaches another team\'s project', async () => {
      const { prisma, svc } = setup();
      await svc.upsert('proj-b', { secrets: { B_SECRET: VALUE } }, 'owner-b');
      await expect(svc.list('proj-b', 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.upsert('proj-b', { secrets: { B_SECRET: 'overwritten' } }, 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.remove('proj-b', 'B_SECRET', 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      // Same name in A is A's own row; B's row is untouched.
      await svc.upsert('proj-a', { secrets: { B_SECRET: 'a-value' } }, 'owner-a');
      await svc.remove('proj-a', 'B_SECRET', 'owner-a');
      const b = prisma.projectFunctionSecret.rows.filter((r: any) => r.projectId === 'proj-b');
      expect(b).toHaveLength(1);
      expect(decryptRequired(b[0].valueEnc)).toBe(VALUE);
      await expect(svc.list('proj-a', 'owner-a')).resolves.toEqual([]);
    });

    it('no caller at all is refused', async () => {
      const { svc } = setup();
      await expect(svc.list('proj-a', undefined)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('gates', () => {
    it.each(['server', 'kill_switch'] as const)('%s off: every verb answers 404', async (closed) => {
      const { svc } = setup({ closed });
      await expect(svc.list('proj-a', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.upsert('proj-a', { secrets: { A: 'x' } }, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.remove('proj-a', 'A', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each([
      ['project switch', { modules: {} }],
      ['plan', { planFeatures: {} }],
    ])('%s off: every verb answers 403', async (_label, opts) => {
      const { svc } = setup(opts as any);
      await expect(svc.list('proj-a', 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.upsert('proj-a', { secrets: { A: 'x' } }, 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.remove('proj-a', 'A', 'owner-a')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});

describe('secret names', () => {
  it.each(['A', 'STRIPE_KEY', '_X', 'A1_B2'])('accepts %s', (n) => expect(validateSecretName(n)).toBe(n));
  it.each(['', 'a', '1A', 'A-B', 'A B', 'X'.repeat(65), 'BASEFYIO_URL', 'BF_X', 'SUPABASE_URL', 'DENO_DIR',
    // Security review 2026-12-15 (F2): loader, libc, TLS, proxy and process settings.
    'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'DYLD_INSERT_LIBRARIES', 'GCONV_PATH', 'MALLOC_CHECK_', 'GLIBC_TUNABLES', 'NODE_OPTIONS',
    'NPM_CONFIG_REGISTRY', 'RUST_LOG', 'SSL_CERT_FILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'HOME', 'PATH', 'TMPDIR', 'LOCPATH', 'HOSTALIASES', 'RES_OPTIONS'])('refuses %j', (n) => {
    expect(() => validateSecretName(n)).toThrow(BadRequestException);
  });

  it('parses both body shapes', () => {
    expect(parseSecretEntries({ secrets: [{ name: 'A', value: '1' }] })).toEqual([{ name: 'A', value: '1' }]);
    expect(parseSecretEntries({ secrets: { A: '1', B: '' } })).toEqual([
      { name: 'A', value: '1' },
      { name: 'B', value: '' },
    ]);
    expect(() => parseSecretEntries({})).toThrow(BadRequestException);
    expect(() => parseSecretEntries({ secrets: [] })).toThrow(BadRequestException);
  });

  it('E3/E9: every write bumps the environment stamp, so the next call on any replica reloads the function', async () => {
    const { prisma, svc: plain } = setup();
    const bump = jest.fn(async () => undefined);
    const svc = new FunctionSecretsService(prisma, (plain as any).gates, { bump } as any);
    process.env.DB_CRED_ENC_KEY = KEY;
    resetFieldCryptoKeyCacheForTests();
    await svc.upsert('proj-a', { secrets: { API_TOKEN: 'v1' } }, 'owner-a');
    expect(bump).toHaveBeenCalledWith('proj-a');
    await svc.remove('proj-a', 'API_TOKEN', 'owner-a');
    expect(bump).toHaveBeenCalledTimes(2);
  });
});
