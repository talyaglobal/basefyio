/**
 * Secrets at rest, against a real PostgreSQL with the migrations applied (FN_PG_TEST_URL): what the table holds, and what the code reads.
 */
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const url = process.env.FN_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

import { randomUUID } from 'crypto';
import { decryptField, isEncrypted } from '../common/crypto/field-crypto';
import { PrismaService } from './prisma.service';

(url ? describe : describe.skip)('customer secrets in the real tables', () => {
  let prisma: PrismaService;
  const id = randomUUID();
  const stored = async (table: string, column: string, where: string) =>
    (await prisma.$queryRawUnsafe<any[]>(`SELECT ${column} AS v FROM ${table} WHERE ${where} = '${id}'`))[0].v as string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await prisma.team.create({ data: { id, name: 'T', slug: `t-${id}`, githubOAuthToken: 'gho_1' } });
    await prisma.project.create({
      data: { id, name: 'P', slug: `p-${id}`, teamId: id, dbName: `d_${id}`, dbUser: 'u', dbPassword: 'pw', anonKey: `a-${id}`, serviceKey: `s-${id}`, keycloakRealm: `r-${id}`, githubToken: 'ghp_1', authConfig: { create: {} } },
    });
  });
  afterAll(async () => {
    await prisma?.project.deleteMany({ where: { id } });
    await prisma?.team.deleteMany({ where: { id } });
    await prisma?.$disconnect();
  });

  it('stores tokens encrypted and reads them back', async () => {
    for (const [table, column, value] of [['teams', 'github_oauth_token', 'gho_1'], ['projects', 'github_token', 'ghp_1']]) {
      const raw = await stored(table, column, 'id');
      expect(isEncrypted(raw)).toBe(true);
      expect(decryptField(raw)).toBe(value);
    }
    expect((await prisma.team.findUnique({ where: { id } }))!.githubOAuthToken).toBe('gho_1');
    expect((await prisma.project.findUnique({ where: { id } }))!.githubToken).toBe('ghp_1');
  });

  it('stores provider secrets encrypted on update, and a row written before that still reads', async () => {
    await prisma.projectAuthConfig.update({ where: { projectId: id }, data: { googleClientSecret: 'g', smtpPass: 'enc:v1:typed' } });
    expect(isEncrypted(await stored('project_auth_configs', 'google_client_secret', 'project_id'))).toBe(true);
    expect(await stored('project_auth_configs', 'smtp_pass', 'project_id')).not.toBe('enc:v1:typed');
    await prisma.$executeRawUnsafe(`UPDATE project_auth_configs SET resend_api_key = 're_old' WHERE project_id = '${id}'`);
    expect(await prisma.projectAuthConfig.findUnique({ where: { projectId: id } })).toMatchObject({ googleClientSecret: 'g', smtpPass: 'enc:v1:typed', resendApiKey: 're_old' });
    expect((await prisma.project.findUnique({ where: { id }, include: { authConfig: true } }))!.authConfig).toMatchObject({ googleClientSecret: 'g' });
  });
});
