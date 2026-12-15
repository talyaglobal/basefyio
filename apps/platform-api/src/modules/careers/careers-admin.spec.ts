import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PassThrough } from 'stream';
import { CareersAdminController } from './careers-admin.controller';
import { CareersAdminService, missingForPublish } from './careers-admin.service';
import { CareersSeedService } from './careers-seed.service';
import { DRAFT_POSTINGS } from './careers-drafts';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { CAREERS_BUCKET, SEEDED_SETTING_KEY } from './careers.constants';

const ID = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';

function posting(extra: Record<string, unknown> = {}) {
  return {
    id: ID,
    slug: 'backend-engineer',
    title: 'Backend Engineer',
    team: 'Platform',
    location: null,
    workMode: null,
    employmentType: 'FULL_TIME',
    compensation: null,
    summary: 'Work on the API.',
    about: 'About',
    responsibilities: 'Do',
    requirements: 'Know',
    niceToHave: null,
    offer: null,
    status: 'DRAFT',
    sortOrder: 0,
    publishedAt: null,
    closesAt: null,
    closedAt: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

function application(extra: Record<string, unknown> = {}) {
  const now = new Date('2026-12-15T10:00:00Z');
  return {
    id: ID,
    reference: 'BF-ABC123',
    postingId: 'p1',
    postingTitle: 'Backend Engineer',
    fullName: 'Ana',
    email: 'ana@example.com',
    location: 'Izmir',
    status: 'NEW',
    rating: null,
    talentPoolConsent: false,
    cvKey: `${ID}/0123456789abcdef.pdf`,
    cvFileName: 'Ana CV.pdf',
    cvMime: 'application/pdf',
    cvSize: 10,
    cvSha256: 'f'.repeat(64),
    retainUntil: now,
    consentNoticeAt: now,
    consentNoticeVersion: '2026-12-15',
    createdAt: now,
    updatedAt: now,
    ipHash: 'h'.repeat(64),
    ...extra,
  };
}

function setup() {
  const prisma: any = {
    jobPosting: {
      findFirst: jest.fn(async () => posting()),
      findMany: jest.fn(async () => [posting()]),
      update: jest.fn(async () => ({})),
      create: jest.fn(async ({ data }: any) => ({ ...posting(), ...data })),
      count: jest.fn(async () => 1),
    },
    jobApplication: {
      findUnique: jest.fn(async () => application()),
      findMany: jest.fn(async () => []),
      groupBy: jest.fn(async () => []),
      count: jest.fn(async () => 0),
      update: jest.fn(() => 'update-op'),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    jobApplicationEvent: {
      findMany: jest.fn(async () => []),
      createMany: jest.fn(() => 'events-op'),
      create: jest.fn(async () => ({})),
    },
    user: { findUnique: jest.fn(async () => ({ firstName: 'Root', lastName: 'User', email: 'r@x' })) },
    $transaction: jest.fn(async (ops: any) => ops),
  };
  const storage = {
    getPlatformObject: jest.fn(async () => {
      const stream = new PassThrough();
      stream.end(Buffer.from('%PDF-'));
      return { stream, stat: { size: 5 } };
    }),
    removePlatformObject: jest.fn(async () => undefined),
  };
  const flags = { isEnabled: jest.fn(async () => false), set: jest.fn(async (_n: string, v: boolean) => ({ careers: v })) };
  const service = new CareersAdminService(prisma, storage as any, flags as any);
  return { prisma, storage, flags, service };
}

describe('careers admin routes', () => {
  it('are root only: JwtAuthGuard and RootRoleGuard on the whole controller', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CareersAdminController)).toEqual([JwtAuthGuard, RootRoleGuard]);
  });

  it('publishing needs title, summary, team, location (or Remote), about, responsibilities, requirements', async () => {
    expect(missingForPublish(posting({ team: ' ', about: '' }) as any)).toEqual(['team', 'location', 'about']);
    expect(missingForPublish(posting({ workMode: 'REMOTE' }) as any)).toEqual([]);
    expect(missingForPublish(posting({ location: 'Izmir', closesAt: new Date(Date.now() - 1000) }) as any)).toEqual(['closesAt']);

    const t = setup();
    const err = await t.service.publishPosting(ID).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual({ message: expect.stringContaining('location'), code: 'posting_incomplete', details: { missing: ['location'] } });
    expect(t.prisma.jobPosting.update).not.toHaveBeenCalled();

    t.prisma.jobPosting.findFirst.mockResolvedValue(posting({ location: 'Izmir, Türkiye' }));
    await t.service.publishPosting(ID);
    expect(t.prisma.jobPosting.update).toHaveBeenCalledWith({
      where: { id: ID },
      data: { status: 'PUBLISHED', publishedAt: expect.any(Date), closedAt: null },
    });
  });

  it('the slug is reserved for open-application and locked after publishing', async () => {
    const t = setup();
    await expect(t.service.createPosting({ title: 'X', slug: 'open-application' })).rejects.toBeInstanceOf(BadRequestException);
    t.prisma.jobPosting.findFirst.mockResolvedValue(posting({ status: 'PUBLISHED', location: 'Izmir' }));
    const err = await t.service.updatePosting(ID, { slug: 'new-slug' }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'slug_locked' });
    t.prisma.jobPosting.update.mockRejectedValueOnce(Object.assign(new Error('u'), { code: 'P2002', meta: { target: ['slug'] } }));
    t.prisma.jobPosting.findFirst.mockResolvedValue(posting());
    await expect(t.service.updatePosting(ID, { slug: 'taken' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('a new posting gets a free slug from its title and starts as a draft', async () => {
    const t = setup();
    t.prisma.jobPosting.findMany.mockResolvedValueOnce([{ slug: 'backend-engineer' }]);
    await t.service.createPosting({ title: 'Backend Engineer' });
    expect(t.prisma.jobPosting.create.mock.calls[0][0].data).toMatchObject({ slug: 'backend-engineer-2', status: 'DRAFT', team: '' });
  });

  it('postings list answers { items } with applicationCount and newCount', async () => {
    const t = setup();
    t.prisma.jobApplication.groupBy.mockResolvedValue([
      { postingId: ID, status: 'NEW', _count: { _all: 2 } },
      { postingId: ID, status: 'REJECTED', _count: { _all: 3 } },
    ]);
    const res = await t.service.listPostings();
    expect(res.items[0]).toMatchObject({ id: ID, applicationCount: 5, newCount: 2 });
  });

  it('status and rating changes write events with the actor; null clears the rating', async () => {
    const t = setup();
    t.prisma.jobApplication.findUnique.mockResolvedValue(application({ rating: 3 }));
    await t.service.updateApplication(ID, 'root1', { status: 'INTERVIEW' as any, rating: null });
    const events = t.prisma.jobApplicationEvent.createMany.mock.calls[0][0].data;
    expect(events).toEqual([
      expect.objectContaining({ kind: 'status', fromStatus: 'NEW', toStatus: 'INTERVIEW', actorUserId: 'root1', actorName: 'Root User' }),
      expect.objectContaining({ kind: 'rating', body: null }),
    ]);
    expect(t.prisma.jobApplication.update).toHaveBeenCalledWith({ where: { id: ID }, data: { status: 'INTERVIEW', rating: null } });
  });

  it('an application answer has its events and never the address hash or the object key', async () => {
    const t = setup();
    const res: any = await t.service.getApplication(ID);
    expect(res).toHaveProperty('events');
    expect(res).not.toHaveProperty('ipHash');
    expect(res).not.toHaveProperty('cvKey');
    expect(res.cv).toMatchObject({ fileName: 'Ana CV.pdf', mime: 'application/pdf' });
    expect(t.prisma.jobApplicationEvent.findMany.mock.calls[0][0].select).toEqual({
      id: true, kind: true, fromStatus: true, toStatus: true, body: true, actorName: true, createdAt: true,
    });
  });

  it('application counts have one key per status plus total; postingId=open means no posting', async () => {
    const t = setup();
    t.prisma.jobApplication.groupBy.mockResolvedValue([{ status: 'NEW', _count: { _all: 4 } }]);
    const res = await t.service.listApplications({ postingId: 'open', limit: 10 });
    expect(res.counts).toEqual({ NEW: 4, REVIEWING: 0, INTERVIEW: 0, OFFER: 0, HIRED: 0, REJECTED: 0, WITHDRAWN: 0, total: 4 });
    expect(t.prisma.jobApplication.findMany.mock.calls[0][0].where.AND).toContainEqual({ postingId: null });
  });

  it('CV download: attachment, nosniff, the stored (sniffed) type, a safe file name', async () => {
    const t = setup();
    t.prisma.jobApplication.findUnique.mockResolvedValue(application({ cvFileName: 'a"b\r\n.pdf', cvMime: 'application/pdf' }));
    const controller = new CareersAdminController(t.service);
    const headers: Record<string, string> = {};
    const res: any = new PassThrough();
    res.setHeader = (k: string, v: string) => (headers[k.toLowerCase()] = v);
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    await controller.downloadCv(ID, res);
    await new Promise((r) => res.on('finish', r));
    expect(headers['content-type']).toBe('application/pdf');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-disposition']).toMatch(/^attachment; filename="[^"\r\n]*"; filename\*=UTF-8''/);
    expect(headers['cache-control']).toContain('no-store');
    expect(Buffer.concat(chunks).toString()).toBe('%PDF-');
  });

  it('erasure removes the CV object, then the row (events cascade); a storage failure deletes nothing', async () => {
    const t = setup();
    await expect(t.service.deleteApplication(ID)).resolves.toEqual({ deleted: true });
    expect(t.storage.removePlatformObject).toHaveBeenCalledWith(CAREERS_BUCKET, `${ID}/0123456789abcdef.pdf`);
    expect(t.prisma.jobApplication.deleteMany).toHaveBeenCalledWith({ where: { id: ID } });
    expect(t.storage.removePlatformObject.mock.invocationCallOrder[0]).toBeLessThan(t.prisma.jobApplication.deleteMany.mock.invocationCallOrder[0]);

    const u = setup();
    u.storage.removePlatformObject.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    await expect(u.service.deleteApplication(ID)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(u.prisma.jobApplication.deleteMany).not.toHaveBeenCalled();

    const v = setup();
    v.storage.removePlatformObject.mockRejectedValue(Object.assign(new Error('gone'), { code: 'NoSuchKey' }));
    await expect(v.service.deleteApplication(ID)).resolves.toEqual({ deleted: true });
  });

  it('purge-expired deletes every application past retainUntil and returns the count', async () => {
    const t = setup();
    t.prisma.jobApplication.findMany
      .mockResolvedValueOnce([{ id: 'a1', cvKey: 'a1/x.pdf' }, { id: 'a2', cvKey: null }])
      .mockResolvedValueOnce([]);
    await expect(t.service.purgeExpired()).resolves.toEqual({ deleted: 2, failed: 0 });
    expect(t.prisma.jobApplication.findMany.mock.calls[0][0].where.retainUntil).toEqual({ lt: expect.any(Date) });
    expect(t.prisma.jobApplication.deleteMany).toHaveBeenCalledTimes(2);
  });

  it('the accepting switch sets the careers feature flag', async () => {
    const t = setup();
    await expect(t.service.setAccepting(true)).resolves.toEqual({ accepting: true });
    expect(t.flags.set).toHaveBeenCalledWith('careers', true);
  });
});

describe('draft seed', () => {
  function seedSetup(opts: { seeded?: boolean; rows?: number }) {
    const tx: any = {
      $executeRaw: jest.fn(async () => 1),
      systemSetting: { findUnique: jest.fn(async () => (opts.seeded ? { key: SEEDED_SETTING_KEY } : null)), create: jest.fn(async () => ({})) },
      jobPosting: { count: jest.fn(async () => opts.rows ?? 0), createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    };
    const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
    return { tx, service: new CareersSeedService(prisma) };
  }

  it('inserts three drafts into an empty table, under a lock, and marks the setting in the same transaction', async () => {
    const { tx, service } = seedSetup({});
    await expect(service.seedOnce()).resolves.toBe(3);
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.jobPosting.createMany).toHaveBeenCalledWith({ data: expect.any(Array), skipDuplicates: true });
    expect(tx.systemSetting.create).toHaveBeenCalledWith({ data: { key: SEEDED_SETTING_KEY, value: expect.objectContaining({ inserted: 3 }) } });
  });

  it('never runs twice and never writes over existing postings', async () => {
    const seeded = seedSetup({ seeded: true });
    await expect(seeded.service.seedOnce()).resolves.toBe(0);
    expect(seeded.tx.jobPosting.createMany).not.toHaveBeenCalled();
    const used = seedSetup({ rows: 2 });
    await expect(used.service.seedOnce()).resolves.toBe(0);
    expect(used.tx.jobPosting.createMany).not.toHaveBeenCalled();
    expect(used.tx.systemSetting.create).toHaveBeenCalled();
  });

  it('the drafts are drafts with no location and no compensation, and cannot be published as they are', () => {
    expect(DRAFT_POSTINGS.map((p) => p.title)).toEqual(['Backend Engineer', 'Frontend Engineer', 'Developer Advocate']);
    for (const p of DRAFT_POSTINGS) {
      expect(p.status).toBeUndefined();
      expect(p.location).toBeUndefined();
      expect(p.compensation).toBeUndefined();
      expect(p.workMode).toBeUndefined();
      expect(missingForPublish({ ...p, location: null, workMode: null, closesAt: null } as any)).toEqual(['location']);
      expect(p.summary.length).toBeLessThanOrEqual(300);
    }
  });
});
