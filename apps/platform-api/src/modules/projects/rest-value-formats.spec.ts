import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { PublicApiService } from './public-api.service';

function service(modules: unknown, role = 'OWNER') {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => ({ id: 'p1', teamId: 't1', modules })),
      update: jest.fn(async () => ({})),
    },
  };
  svc.assertTeamMember = jest.fn(async () => role);
  svc.activity = { append: jest.fn(async () => undefined) };
  return svc;
}

/** #442: the per-project switch for PostgREST value formats. */
describe('REST value formats setting', () => {
  it('reads off for a project that never set it', async () => {
    expect(await service({}).getRestValueFormats('p1', 'u1')).toEqual({ postgrestTypes: false });
    expect(await service(null).getRestValueFormats('p1', 'u1')).toEqual({ postgrestTypes: false });
  });

  it('turns it on next to the other module flags, and off again', async () => {
    const on = service({ ai: false });
    expect(await on.updateRestValueFormats('p1', 'u1', true)).toEqual({ postgrestTypes: true });
    expect(on.prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { modules: { ai: false, restPostgrestTypes: true } } });
    const off = service({ ai: false, restPostgrestTypes: true });
    await off.updateRestValueFormats('p1', 'u1', false);
    expect(off.prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { modules: { ai: false } } });
  });

  it('writes nothing when the value does not change', async () => {
    const svc = service({});
    await svc.updateRestValueFormats('p1', 'u1', false);
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it('owners and admins only; a boolean only', async () => {
    await expect(service({}, 'DEVELOPER').updateRestValueFormats('p1', 'u1', true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service({}).updateRestValueFormats('p1', 'u1', 'yes')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a request with the switch on runs on its own pool, the default request on the usual one', async () => {
    const api: any = Object.create(PublicApiService.prototype);
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    api.getPool = jest.fn(async () => ({ connect: async () => client }));
    await api.runRlsTransaction('p1', { role: 'anon' }, async () => 1);
    await api.runRlsTransaction('p1', { role: 'anon', postgrestTypes: true }, async () => 1);
    expect(api.getPool.mock.calls).toEqual([['p1', false], ['p1', true]]);
  });
});
