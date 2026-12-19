import { ConflictException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { conflictMessage, conflictingFields } from './project-update-conflict';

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
    expect(err.getResponse()).toMatchObject({ code: 'PROJECT_EDIT_CONFLICT', fields: ['description'] });
    expect(err.getResponse().message).toContain('description was changed');
    expect(prisma.project.update).not.toHaveBeenCalled();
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
