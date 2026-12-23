import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { PublicApiService } from './public-api.service';

/**
 * `stored` stands for the row in the database. The raw write is applied to it the way Postgres
 * would: jsonb_set on the one key, or `modules - key`; anything else fails the test.
 */
function service(modules: unknown, role = 'OWNER') {
  const svc: any = Object.create(ProjectsService.prototype);
  const db = { stored: (modules && typeof modules === 'object' ? { ...(modules as object) } : {}) as Record<string, unknown> };
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => ({ id: 'p1', teamId: 't1', modules })),
      // A whole-object write, as the old code did: replaces everything stored.
      update: jest.fn(async ({ data }: any) => {
        db.stored = { ...data.modules };
        return {};
      }),
    },
    $executeRawUnsafe: jest.fn(async (sql: string, key: string, id: string) => {
      if (id !== 'p1') return 0;
      if (/jsonb_set\(.*ARRAY\[\$1::text\], 'true'::jsonb, true\)/.test(sql)) db.stored = { ...db.stored, [key]: true };
      else if (/"modules" - \$1::text/.test(sql)) {
        const { [key]: _gone, ...rest } = db.stored;
        db.stored = rest;
      } else throw new Error(`unexpected SQL: ${sql}`);
      return 1;
    }),
  };
  svc.assertTeamMember = jest.fn(async () => role);
  svc.activity = { append: jest.fn(async () => undefined) };
  svc.keyCache = { invalidateProject: jest.fn() };
  return { svc, db };
}

/** #442: the per-project switch for PostgREST value formats. */
describe('REST value formats setting', () => {
  it('reads off for a project that never set it', async () => {
    expect(await service({}).svc.getRestValueFormats('p1', 'u1')).toEqual({ postgrestTypes: false });
    expect(await service(null).svc.getRestValueFormats('p1', 'u1')).toEqual({ postgrestTypes: false });
  });

  it('turns it on next to the other module flags, and off again, writing only its own key', async () => {
    const on = service({ ai: false });
    expect(await on.svc.updateRestValueFormats('p1', 'u1', true)).toEqual({ postgrestTypes: true });
    expect(on.db.stored).toEqual({ ai: false, restPostgrestTypes: true });
    expect(on.svc.prisma.$executeRawUnsafe.mock.calls[0].slice(1)).toEqual(['restPostgrestTypes', 'p1']);
    expect(on.svc.prisma.project.update).not.toHaveBeenCalled();
    expect(on.svc.keyCache.invalidateProject).toHaveBeenCalledWith('p1');
    const off = service({ ai: false, restPostgrestTypes: true });
    await off.svc.updateRestValueFormats('p1', 'u1', false);
    expect(off.db.stored).toEqual({ ai: false });
    expect(off.svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it('a sibling key saved between its read and its write survives (channel access rules)', async () => {
    for (const [from, to] of [[false, true], [true, false]] as const) {
      const { svc, db } = service(from ? { restPostgrestTypes: true } : {});
      const rules = { enabled: true, rules: [{ pattern: 'broadcast:private-*', join: ['authenticated'], send: [], presence: [] }] };
      // Another request stores the channel access rules after this one read `modules`.
      svc.prisma.project.findFirst.mockImplementationOnce(async () => {
        const stale = { id: 'p1', teamId: 't1', modules: { ...db.stored } };
        db.stored = { ...db.stored, realtime_channel_access: rules };
        return stale;
      });
      await svc.updateRestValueFormats('p1', 'u1', to);
      expect(db.stored.realtime_channel_access).toEqual(rules);
      expect(db.stored.restPostgrestTypes === true).toBe(to);
    }
  });

  it('writes nothing when the value does not change', async () => {
    const { svc } = service({});
    await svc.updateRestValueFormats('p1', 'u1', false);
    expect(svc.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it('owners and admins only; a boolean only', async () => {
    const member = service({}, 'DEVELOPER');
    await expect(member.svc.updateRestValueFormats('p1', 'u1', true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service({}).svc.updateRestValueFormats('p1', 'u1', 'yes')).rejects.toBeInstanceOf(BadRequestException);
    expect(member.svc.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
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

/** #622: the per-project switch for spreadsheet formulas in REST CSV answers. */
describe('CSV formula protection setting', () => {
  it('reads off until the project turns it on', async () => {
    expect(await service({}).svc.getRestCsv('p1', 'u1')).toEqual({ formulaGuard: false });
    expect(await service({ restCsvFormulaGuard: true }).svc.getRestCsv('p1', 'u1')).toEqual({ formulaGuard: true });
  });

  it('writes only its own key, and drops the cached keys', async () => {
    const on = service({ restPostgrestTypes: true });
    expect(await on.svc.updateRestCsv('p1', 'u1', true)).toEqual({ formulaGuard: true });
    expect(on.db.stored).toEqual({ restPostgrestTypes: true, restCsvFormulaGuard: true });
    expect(on.svc.keyCache.invalidateProject).toHaveBeenCalledWith('p1');
    const off = service({ restPostgrestTypes: true, restCsvFormulaGuard: true });
    await off.svc.updateRestCsv('p1', 'u1', false);
    expect(off.db.stored).toEqual({ restPostgrestTypes: true });
  });

  it('writes nothing when the value does not change', async () => {
    const { svc } = service({});
    await svc.updateRestCsv('p1', 'u1', false);
    expect(svc.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(svc.activity.append).not.toHaveBeenCalled();
  });

  it('owners and admins only; a boolean only', async () => {
    const member = service({}, 'DEVELOPER');
    await expect(member.svc.updateRestCsv('p1', 'u1', true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service({}).svc.updateRestCsv('p1', 'u1', 'yes')).rejects.toBeInstanceOf(BadRequestException);
    expect(member.svc.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});
