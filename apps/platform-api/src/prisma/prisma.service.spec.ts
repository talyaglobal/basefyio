// A 32-byte key before anything reads the env (field-crypto caches it lazily).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

jest.mock('@prisma/client', () => ({
  PrismaClient: class {
    middleware: ((params: any, next: (p: any) => Promise<any>) => Promise<any>) | null = null;
    $use(fn: any) {
      this.middleware = fn;
    }
    async $connect() {}
    async $disconnect() {}
  },
}));

import { isEncrypted, decryptField, encryptField } from '../common/crypto/field-crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AUTH_CONFIG_SECRET_FIELDS, CUSTOMER_SECRET_COLUMNS, CUSTOMER_SECRET_FIELDS, PrismaService } from './prisma.service';

/** The middleware under test, with a `next` that echoes what it was given. */
function middleware() {
  const svc: any = new PrismaService();
  svc.installCredentialCrypto();
  return svc.middleware as (params: any, next: (p: any) => Promise<any>) => Promise<any>;
}

describe('PrismaService credential middleware', () => {
  it('encrypts both the owner and the read-only password on write', async () => {
    const mw = middleware();
    const seen: any[] = [];
    await mw(
      { model: 'Project', action: 'create', args: { data: { dbPassword: 'owner-pw', dbReadonlyPassword: 'ro-pw', name: 'x' } } },
      async (p) => {
        seen.push(p.args.data);
        return null;
      },
    );
    expect(isEncrypted(seen[0].dbPassword)).toBe(true);
    expect(isEncrypted(seen[0].dbReadonlyPassword)).toBe(true);
    expect(decryptField(seen[0].dbPassword)).toBe('owner-pw');
    expect(decryptField(seen[0].dbReadonlyPassword)).toBe('ro-pw');
    expect(seen[0].name).toBe('x');
  });

  it('handles upsert create/update branches and leaves null or absent fields alone', async () => {
    const mw = middleware();
    const args = {
      where: { id: 'p1' },
      create: { dbPassword: 'a', dbReadonlyPassword: null },
      update: { dbReadonlyPassword: 'b' },
    };
    await mw({ model: 'Project', action: 'upsert', args }, async () => null);
    expect(isEncrypted(args.create.dbPassword)).toBe(true);
    expect(args.create.dbReadonlyPassword).toBeNull();
    expect(isEncrypted(args.update.dbReadonlyPassword as string)).toBe(true);
  });

  it('does not encrypt twice', async () => {
    const mw = middleware();
    const once: any = { dbPassword: 'a', dbReadonlyPassword: 'b' };
    await mw({ model: 'Project', action: 'update', args: { data: once } }, async () => null);
    const { dbPassword, dbReadonlyPassword } = once;
    await mw({ model: 'Project', action: 'update', args: { data: once } }, async () => null);
    expect(once.dbPassword).toBe(dbPassword);
    expect(once.dbReadonlyPassword).toBe(dbReadonlyPassword);
  });

  it('decrypts both fields on the way out, for single rows and arrays', async () => {
    const mw = middleware();
    const stored = { dbPassword: 'enc', dbReadonlyPassword: 'enc' } as any;
    await mw({ model: 'Project', action: 'update', args: { data: { dbPassword: 'o', dbReadonlyPassword: 'r' } } }, async (p) => {
      stored.dbPassword = p.args.data.dbPassword;
      stored.dbReadonlyPassword = p.args.data.dbReadonlyPassword;
      return null;
    });

    const one = await mw({ model: 'Project', action: 'findFirst', args: {} }, async () => ({ ...stored }));
    expect(one).toEqual({ dbPassword: 'o', dbReadonlyPassword: 'r' });

    const many = await mw({ model: 'Project', action: 'findMany', args: {} }, async () => [{ ...stored }, { ...stored, dbReadonlyPassword: null }]);
    expect(many).toEqual([
      { dbPassword: 'o', dbReadonlyPassword: 'r' },
      { dbPassword: 'o', dbReadonlyPassword: null },
    ]);
  });

  it('reads mail and sign-in provider secrets in either form, on their own and through the project', async () => {
    const mw = middleware();
    const row = () => ({ smtpPass: encryptField('mail'), googleClientSecret: 'plain', captchaSecretKey: encryptField('c'), smtpHost: 'h' });
    const own: any = await mw({ model: 'ProjectAuthConfig', action: 'findUnique', args: {} }, async () => row());
    expect(own).toMatchObject({ smtpPass: 'mail', googleClientSecret: 'plain', smtpHost: 'h' });
    expect(isEncrypted(own.captchaSecretKey)).toBe(true); // decrypted by its own service
    const nested: any = await mw({ model: 'Project', action: 'findUnique', args: {} }, async () => ({ id: 'p', authConfig: row() }));
    expect(nested.authConfig.smtpPass).toBe('mail');
    expect(await mw({ model: 'Project', action: 'findUnique', args: {} }, async () => null)).toBeNull();
  });

  it('returns a typed value that only looks encrypted as it is, and still refuses a damaged database password', async () => {
    const mw = middleware();
    const bad = 'enc:v1:not-ciphertext';
    const find = (model: string, row: any) => mw({ model, action: 'findMany', args: {} }, async () => [row]);
    expect(await find('ProjectAuthConfig', { smtpPass: bad })).toEqual([{ smtpPass: bad }]);
    expect(await find('Team', { githubOAuthToken: bad })).toEqual([{ githubOAuthToken: bad }]);
    expect(await find('Project', { vercelToken: bad, authConfig: { smtpPass: bad } })).toEqual([{ vercelToken: bad, authConfig: { smtpPass: bad } }]);
    await expect(find('Project', { dbPassword: bad })).rejects.toThrow();
  });

  it('backfills exactly the columns of the encrypted fields', () => {
    const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const expected: Record<string, string[]> = {};
    for (const [model, fields] of Object.entries(CUSTOMER_SECRET_FIELDS)) {
      const body = new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`).exec(schema)![1];
      const table = /@@map\("(\w+)"\)/.exec(body)![1];
      expected[table] = fields!.map((f) => new RegExp(`^\\s+${f}\\s.*@map\\("(\\w+)"\\)`, 'm').exec(body)![1]);
    }
    expect(CUSTOMER_SECRET_COLUMNS).toEqual(expected);
  });

  it('covers every secret column of the project auth settings', () => {
    const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const model = /model ProjectAuthConfig \{([\s\S]*?)\n\}/.exec(schema)![1];
    const secrets = [...model.matchAll(/^\s+(\w*(?:Secret|ApiKey|AccessKey|SecretKey|Pass))\s+String/gm)].map((m) => m[1]);
    expect(secrets.filter((f) => f !== 'captchaSecretKey').sort()).toEqual([...AUTH_CONFIG_SECRET_FIELDS].sort());
  });

  it('ignores other models entirely', async () => {
    const mw = middleware();
    const data = { dbPassword: 'plain' };
    const result = await mw({ model: 'Team', action: 'create', args: { data } }, async () => ({ dbPassword: 'plain' }));
    expect(data.dbPassword).toBe('plain');
    expect(result).toEqual({ dbPassword: 'plain' });
  });

  it('reads the GitHub and Vercel token of a team, encrypted or not, and leaves the Buildfyio one to its service', async () => {
    const mw = middleware();
    const buildfyio = encryptField('bf');
    const rows = await mw({ model: 'Team', action: 'findMany', args: {} }, async () => [
      { id: 'a', githubOAuthToken: encryptField('gh'), vercelOAuthToken: encryptField('vc'), buildfyioToken: buildfyio },
      { id: 'b', githubOAuthToken: 'gho_plain', vercelOAuthToken: null },
    ]);
    expect(rows).toEqual([
      { id: 'a', githubOAuthToken: 'gh', vercelOAuthToken: 'vc', buildfyioToken: buildfyio },
      { id: 'b', githubOAuthToken: 'gho_plain', vercelOAuthToken: null },
    ]);
  });

  it('reads the integration tokens of a project in either form', async () => {
    const mw = middleware();
    const row = await mw({ model: 'Project', action: 'findUnique', args: {} }, async () => ({
      dbPassword: encryptField('pw'), githubToken: encryptField('gh'), vercelToken: 'vc_plain',
    }));
    expect(row).toEqual({ dbPassword: 'pw', githubToken: 'gh', vercelToken: 'vc_plain' });
  });

  it.each([
    ['Team', 'githubOAuthToken'],
    ['Project', 'vercelToken'],
    ['ProjectAuthConfig', 'smtpPass'],
  ])('stores %s.%s encrypted on every kind of write and reads it back', async (model, field) => {
    const mw = middleware();
    for (const value of ['secret', 'enc:v1:typed-by-a-customer']) {
      const row = { [field]: value, name: 'x' };
      const writes: any[] = [];
      const next = async (p: any) => {
        for (const part of [p.args.data, p.args.create, p.args.update].flat()) if (part) writes.push(part);
        return null;
      };
      await mw({ model, action: 'update', args: { data: row } }, next);
      await mw({ model, action: 'createMany', args: { data: [row] } }, next);
      await mw({ model, action: 'upsert', args: { create: row, update: row } }, next);
      expect(writes).toHaveLength(4);
      expect(row).toEqual({ [field]: value, name: 'x' }); // the caller's object is untouched
      for (const w of writes) {
        expect(w[field]).not.toBe(value);
        expect(w.name).toBe('x');
        const back: any = await mw({ model, action: 'findFirst', args: {} }, async () => ({ ...w }));
        expect(back[field]).toBe(value);
      }
    }
  });

  it('leaves empty, null and absent secrets alone', async () => {
    const mw = middleware();
    let seen: any;
    await mw({ model: 'ProjectAuthConfig', action: 'update', args: { data: { smtpPass: '', googleClientSecret: null, smtpHost: 'h' } } }, async (p) => {
      seen = p.args.data;
      return null;
    });
    expect(seen).toEqual({ smtpPass: '', googleClientSecret: null, smtpHost: 'h' });
  });
});
