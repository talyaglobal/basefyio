import { ConflictException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { BadRequestException } from '@nestjs/common';
import { conflictMessage, conflictingFields, parseUpdatePrecondition } from './project-update-conflict';

/** Two tabs saving the project settings (#73): a stale form is refused with 409 instead of silently winning. */

const ROW = { id: 'p1', teamId: 't1', name: 'Shop', slug: 'shop', description: 'old', folderId: 'f1', storagePrefix: null };

function build(row: Record<string, unknown> = ROW, tagIds: string[] = ['a', 'b']) {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  const updated = { ...row, name: 'New' };
  svc.prisma = {
    project: {
      // the project itself first; a later call is the same-name lookup, which finds nothing
      findFirst: jest.fn().mockResolvedValueOnce(row).mockResolvedValue(null),
      findUnique: jest.fn(async () => updated),
      update: jest.fn(async () => updated),
    },
    projectTagAssignment: {
      findMany: jest.fn(async () => tagIds.map((tagId) => ({ tagId }))),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    projectTag: { count: jest.fn(async () => 1) },
    projectFolder: { findFirst: jest.fn(async () => ({ id: 'f2' })) },
    $transaction: jest.fn(async (fn: any) => fn(svc.prisma)),
  };
  svc.assertTeamMember = jest.fn(async () => undefined);
  svc.activity = { append: jest.fn() };
  svc.teamMemberUserIds = jest.fn(async () => []);
  svc.resolveActorName = jest.fn(async () => 'Ada');
  svc.realtime = { publish: jest.fn() };
  svc.uniqueSlug = jest.fn(async () => 'new');
  svc.toSlug = (s: string) => s.toLowerCase();
  return { svc: svc as ProjectsService, prisma: svc.prisma };
}

describe('ProjectsService.update, stale form', () => {
  it('saves as before when the client sends no base (SDK and CLI)', async () => {
    const { svc, prisma } = build({ ...ROW, name: 'Changed elsewhere' });
    await svc.update('p1', 'u1', { description: 'x' });
    expect(prisma.project.update).toHaveBeenCalled();
  });

  it('saves when every sent field still equals its base', async () => {
    const { svc, prisma } = build();
    await svc.update('p1', 'u1', { description: 'new', base: { description: 'old' } });
    expect(prisma.project.update).toHaveBeenCalled();
  });

  it('refuses with 409 and names the field another tab changed', async () => {
    const { svc, prisma } = build({ ...ROW, description: 'changed in tab 2' });
    const err: any = await svc.update('p1', 'u1', { description: 'mine', base: { description: 'old' } }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'PROJECT_EDIT_CONFLICT', fields: ['description'], details: { count: 1, field: 'description' } });
    expect(err.getResponse().message).toContain('description was changed');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('counts the fields when another tab changed several', async () => {
    const { svc } = build({ ...ROW, name: 'Changed', description: 'changed in tab 2' });
    const err: any = await svc.update('p1', 'u1', { name: 'New', description: 'mine', base: { name: 'Shop', description: 'old' } }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'PROJECT_EDIT_CONFLICT', fields: ['name', 'description'], details: { count: 2, field: 'many', changed: ['name', 'description'] } });
  });

  it('only counts the fields that were sent', async () => {
    const { svc, prisma } = build({ ...ROW, description: 'changed in tab 2' });
    await svc.update('p1', 'u1', { name: 'New', base: { name: 'Shop', description: 'old' } });
    expect(prisma.project.update).toHaveBeenCalled();
  });

  it('compares the tag set, not its order', async () => {
    const same = build(ROW, ['b', 'a']);
    await same.svc.update('p1', 'u1', { tags: ['a'], base: { tags: ['a', 'b'] } });
    expect(same.prisma.project.update).toHaveBeenCalled();

    const changed = build(ROW, ['a', 'b', 'c']);
    await expect(changed.svc.update('p1', 'u1', { tags: ['a'], base: { tags: ['a', 'b'] } })).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('conflictingFields', () => {
  const current = { name: 'Shop', description: null, folderId: null, tags: [] as string[] };

  it('treats an empty description, a missing one and null as the same value', () => {
    expect(conflictingFields({ description: 'x' }, { description: '' }, current)).toEqual([]);
  });

  it('lets a save through when the project already holds the value being saved', () => {
    expect(conflictingFields({ name: 'Shop' }, { name: 'Old name' }, current)).toEqual([]);
  });

  it('names several fields together', () => {
    const out = conflictingFields({ name: 'A', folderId: 'f9' }, { name: 'Old', folderId: 'f0' }, current);
    expect(out).toEqual(['name', 'folderId']);
    expect(conflictMessage(out)).toBe(
      'The project name and folder were changed in another tab or by someone else since you opened this page. Refresh to see the latest values, then save again.',
    );
  });
});

describe('ProjectsService.update, updatedAt / If-Match precondition (#590)', () => {
  const U0 = new Date('2026-12-20T10:00:00.000Z');
  const U1 = new Date('2026-12-20T10:05:00.000Z');
  const row = (updatedAt: Date) => ({ ...ROW, updatedAt });

  it('saves when the client holds the current updatedAt', async () => {
    const { svc, prisma } = build(row(U0));
    prisma.project.updateMany = jest.fn(async () => ({ count: 1 }));
    prisma.project.findUniqueOrThrow = jest.fn(async () => ({ ...ROW, updatedAt: U1, name: 'New' }));
    await svc.update('p1', 'u1', { description: 'x' }, parseUpdatePrecondition({ bodyUpdatedAt: U0.toISOString() }));
    expect(prisma.project.updateMany.mock.calls[0][0].where).toEqual({ id: 'p1', updatedAt: U0 });
  });

  it('refuses a stale updatedAt with 409 and a clear message, and writes nothing', async () => {
    const { svc, prisma } = build(row(U1));
    const err: any = await svc
      .update('p1', 'u1', { description: 'y' }, parseUpdatePrecondition({ bodyUpdatedAt: U0.toISOString() }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'PROJECT_STALE_VERSION', updatedAt: U1.toISOString() });
    expect(err.getResponse().message).toContain('Reload');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('refuses a stale If-Match (quoted or weak) and a stale If-Unmodified-Since', async () => {
    for (const pre of [
      parseUpdatePrecondition({ ifMatch: `"${U0.toISOString()}"` }),
      parseUpdatePrecondition({ ifMatch: `W/"${U0.toISOString()}"` }),
      parseUpdatePrecondition({ ifUnmodifiedSince: U0.toUTCString() }),
    ]) {
      const { svc } = build(row(U1));
      await expect(svc.update('p1', 'u1', { description: 'y' }, pre)).rejects.toBeInstanceOf(ConflictException);
    }
  });

  it('turns a lost race at write time into the same 409', async () => {
    const { svc, prisma } = build(row(U0));
    prisma.project.updateMany = jest.fn(async () => ({ count: 0 }));
    prisma.project.findUnique = jest.fn(async () => ({ updatedAt: U1 }));
    await expect(
      svc.update('p1', 'u1', { description: 'y' }, parseUpdatePrecondition({ ifMatch: U0.toISOString() })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps old clients working: no header and no updatedAt saves as before', async () => {
    for (const pre of [parseUpdatePrecondition({}), parseUpdatePrecondition({ ifMatch: '*' })]) {
      const { svc, prisma } = build(row(U1));
      await svc.update('p1', 'u1', { description: 'y' }, pre);
      expect(prisma.project.update).toHaveBeenCalledTimes(1);
    }
  });

  it('answers 400 for a value that is not a date', () => {
    expect(() => parseUpdatePrecondition({ ifMatch: 'abc' })).toThrow(BadRequestException);
    expect(() => parseUpdatePrecondition({ bodyUpdatedAt: 5 })).toThrow(BadRequestException);
  });
});
