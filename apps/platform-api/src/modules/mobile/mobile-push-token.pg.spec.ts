/** One signed-in device per push token, against a real PostgreSQL with the migrations applied (FN_PG_TEST_URL). */
const url = process.env.FN_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { MobileDevicesService } from './mobile-devices.service';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const CONSTRAINT = 'devices_live_push_token_excl';

(url ? describe : describe.skip)('the owner of a push token in the real table', () => {
  let prisma: PrismaService;
  let service: MobileDevicesService;
  const userId = randomUUID();
  const token = `token-${userId}`;
  const hash = sha256(token);

  const device = async (over: object = {}) =>
    (await prisma.device.create({
      data: { userId, platform: 'ios', name: 'Phone', appVersion: '1.0.0', keycloakUserId: 'kc', sessionId: randomUUID(), ...over },
    })).id;
  const holding = { pushToken: token, pushTokenHash: hash, pushEnvironment: 'production' };
  const holders = async () => (await prisma.device.findMany({ where: { pushTokenHash: hash, revokedAt: null } })).map((d) => d.id);

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    service = new MobileDevicesService(prisma, {} as any, {} as any);
  });
  afterEach(() => prisma.device.deleteMany({ where: { userId } }));
  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: userId } });
    await prisma?.$disconnect();
  });

  it('moves to the device that registers it last', async () => {
    const [a, b] = [await device(), await device()];
    await service.setPushToken(userId, a, { pushToken: token });
    await service.setPushToken(userId, b, { pushToken: token });
    expect(await holders()).toEqual([b]);
    await service.setPushToken(userId, b, { pushToken: token });
    expect(await holders()).toEqual([b]);
  });

  it('many devices at once: none fails and one has it', async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => device()));
    await Promise.all(ids.map((id) => service.setPushToken(userId, id, { pushToken: token })));
    expect(await holders()).toHaveLength(1);
  });

  it('two devices that swap their tokens at once: neither fails', async () => {
    const [a, b] = [await device(), await device()];
    const other = `other-${userId}`;
    const tokenOf = async (id: string) => (await prisma.device.findUnique({ where: { id } }))?.pushToken;
    let [ofA, ofB] = [token, other];
    await service.setPushToken(userId, a, { pushToken: ofA });
    await service.setPushToken(userId, b, { pushToken: ofB });
    for (let i = 0; i < 40; i++) {
      [ofA, ofB] = [ofB, ofA];
      await Promise.all([service.setPushToken(userId, a, { pushToken: ofA }), service.setPushToken(userId, b, { pushToken: ofB })]);
      expect([await tokenOf(a), await tokenOf(b)]).toEqual([ofA, ofB]);
    }
  });

  it('a device that is signed out takes it from nobody', async () => {
    const [a, gone] = [await device(holding), await device({ revokedAt: new Date() })];
    await expect(service.setPushToken(userId, gone, { pushToken: token })).rejects.toMatchObject({ status: 404 });
    expect(await holders()).toEqual([a]);
  });

  it('a second signed-in row with it is refused; signed-out rows are not counted', async () => {
    await device(holding);
    await device({ ...holding, revokedAt: new Date() });
    await expect(device(holding)).rejects.toThrow(CONSTRAINT);
    expect(await holders()).toHaveLength(1);
  });

  it('the version before the constraint still works: it sets its own row first and clears the others after', async () => {
    const [a, b] = [await device(holding), await device()];
    await prisma.$transaction(async (tx) => {
      await tx.device.updateMany({ where: { id: b, userId, revokedAt: null }, data: holding });
      await tx.device.updateMany({
        where: { pushTokenHash: hash, id: { not: b } },
        data: { pushToken: null, pushTokenHash: null, pushEnvironment: null },
      });
    });
    expect(await holders()).toEqual([b]);
    expect((await prisma.device.findUnique({ where: { id: a } }))?.pushToken).toBeNull();
  });

  it('the migration leaves the token with the device used last, and can run twice', async () => {
    const sql = readFileSync(join(__dirname, '../../../prisma/migrations/20270108120000_device_push_token_owner/migration.sql'), 'utf8');
    const undone = new Error('undo');
    // In a transaction that is rolled back: the table is shared.
    await prisma.$transaction(async (tx) => {
      const run = async () => {
        for (const statement of sql.replace(/^--.*$/gm, '').split(';')) if (statement.trim()) await tx.$executeRawUnsafe(statement);
      };
      await tx.$executeRawUnsafe(`ALTER TABLE "devices" DROP CONSTRAINT "${CONSTRAINT}"`);
      const row = (name: string, lastSeenAt: Date, revokedAt: Date | null = null) =>
        tx.device.create({ data: { userId, platform: 'ios', name, appVersion: '1', keycloakUserId: 'kc', sessionId: name, lastSeenAt, revokedAt, ...holding } });
      await row('older', new Date('2027-01-01'));
      await row('newest', new Date('2027-01-03'));
      await row('same time', new Date('2027-01-01'));
      await row('signed out', new Date('2027-01-04'), new Date());
      await run();
      await run();
      const left = await tx.device.findMany({ where: { userId, pushTokenHash: hash }, orderBy: { name: 'asc' } });
      expect(left.map((d) => d.name)).toEqual(['newest', 'signed out']);
      throw undone;
    }).catch((err) => {
      if (err !== undone) throw err;
    });
  });
});
