import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FoldersTagsService } from './folders-tags.service';

function make() {
  const prisma: any = {
    teamMember: {
      findUnique: jest.fn(async () => ({ id: 'm1' })),
      findMany: jest.fn(async () => [{ userId: 'u1' }]),
    },
    projectFolder: {
      findUnique: jest.fn(async () => ({ id: 'f1', teamId: 't1', name: 'a', color: '#fff' })),
      update: jest.fn(async ({ data }: any) => ({ id: 'f1', name: data.name ?? 'a', color: data.color ?? '#fff' })),
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: 'f2', ...data })),
    },
    projectTag: {
      findUnique: jest.fn(async () => ({ id: 'g1', teamId: 't1', name: 'a', color: '#fff' })),
      update: jest.fn(async ({ data }: any) => ({ id: 'g1', ...data })),
      upsert: jest.fn(async () => ({ id: 'g1', name: 'x', color: '#fff' })),
      findMany: jest.fn(async () => []),
    },
  };
  const realtime: any = { publish: jest.fn(async () => undefined) };
  return { svc: new FoldersTagsService(prisma, realtime), prisma };
}

describe('folders and tags: no Prisma operators from the client (SEC-1218-10, -12)', () => {
  const nested = { team: { update: { members: { updateMany: { where: {}, data: { role: 'OWNER' } } } } } };

  it('refuses a nested write on a folder rename and writes nothing', async () => {
    const { svc, prisma } = make();
    await expect(svc.updateFolder('f1', 'u1', nested as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.projectFolder.update).not.toHaveBeenCalled();
  });

  it('refuses a nested write on a tag rename and writes nothing', async () => {
    const { svc, prisma } = make();
    await expect(svc.updateTag('g1', 'u1', { projects: { connect: { slug: 'x' } } } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.projectTag.update).not.toHaveBeenCalled();
  });

  it('refuses operator values on name and color', async () => {
    const { svc } = make();
    await expect(svc.updateFolder('f1', 'u1', { name: { set: 'x' } } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.updateFolder('f1', 'u1', { color: { set: 'x' } } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.updateFolder('f1', 'u1', { name: '   ' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still renames with a plain name and color', async () => {
    const { svc, prisma } = make();
    await svc.updateFolder('f1', 'u1', { name: '  Prod  ', color: '#112233' });
    expect(prisma.projectFolder.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { name: 'Prod', color: '#112233' } });
  });

  it('treats a non-string teamId as no id: no list of another team (query string ?teamId[not]=x)', async () => {
    const { svc, prisma } = make();
    await expect(svc.listFolders({ not: 'zzz' } as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.listTags({ not: 'zzz' } as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.projectFolder.findMany).not.toHaveBeenCalled();
    expect(prisma.projectTag.findMany).not.toHaveBeenCalled();
  });

  it.each([undefined, '', null, ['t1', 't2']])('treats teamId %j as no id: nothing read, nothing created', async (teamId) => {
    const { svc, prisma } = make();
    await expect(svc.listFolders(teamId as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.listTags(teamId as any, 'u1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.createFolder(teamId as any, 'u1', 'Prod')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.createTag(teamId as any, 'u1', 'Prod')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.teamMember.findUnique).not.toHaveBeenCalled();
    expect(prisma.projectFolder.findMany).not.toHaveBeenCalled();
    expect(prisma.projectTag.findMany).not.toHaveBeenCalled();
  });

  it('membership is the exact team and user pair', async () => {
    const { svc, prisma } = make();
    prisma.teamMember.findUnique.mockResolvedValueOnce(null);
    await expect(svc.listFolders('t1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.teamMember.findUnique).toHaveBeenCalledWith({ where: { teamId_userId: { teamId: 't1', userId: 'u1' } } });
  });
});
