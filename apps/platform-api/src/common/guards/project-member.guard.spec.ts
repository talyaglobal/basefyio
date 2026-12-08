import 'reflect-metadata';
import { ExecutionContext, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ProjectMemberGuard } from './project-member.guard';
import { JwtOrApiKeyGuard } from './jwt-or-apikey.guard';
import { DataEngineController } from '../../modules/data-engine/data-engine.controller';
import { DataVectorController } from '../../modules/data-engine/data-vector.controller';

function ctx(req: Record<string, unknown>): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

function prismaWith(opts: { project?: { teamId: string } | null; member?: object | null }) {
  return {
    project: { findUnique: jest.fn(async () => (opts.project === undefined ? { teamId: 't1' } : opts.project)) },
    teamMember: { findUnique: jest.fn(async () => (opts.member === undefined ? { role: 'MEMBER' } : opts.member)) },
  };
}

describe('ProjectMemberGuard', () => {
  it('refuses a dashboard session that is not a member of the project team (cross-tenant bypass)', async () => {
    const prisma = prismaWith({ member: null });
    const guard = new ProjectMemberGuard(prisma as never);
    await expect(
      guard.canActivate(ctx({ user: { sub: 'attacker' }, params: { projectId: 'victim-project' } })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.teamMember.findUnique).toHaveBeenCalledWith({
      where: { teamId_userId: { teamId: 't1', userId: 'attacker' } },
    });
  });

  it('lets a team member through', async () => {
    const guard = new ProjectMemberGuard(prismaWith({}) as never);
    await expect(guard.canActivate(ctx({ user: { sub: 'u1' }, params: { projectId: 'p1' } }))).resolves.toBe(true);
  });

  it('answers 404 for an unknown project', async () => {
    const guard = new ProjectMemberGuard(prismaWith({ project: null }) as never);
    await expect(
      guard.canActivate(ctx({ user: { sub: 'u1' }, params: { projectId: 'nope' } })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets an API key through without a membership lookup (the key guard already bound it to its project)', async () => {
    const prisma = prismaWith({ member: null });
    const guard = new ProjectMemberGuard(prisma as never);
    await expect(
      guard.canActivate(ctx({ apiKeyPayload: { projectId: 'p1', role: 'service' }, params: { projectId: 'p1' } })),
    ).resolves.toBe(true);
    expect(prisma.teamMember.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a request that carries neither a session nor a key', async () => {
    const guard = new ProjectMemberGuard(prismaWith({}) as never);
    await expect(guard.canActivate(ctx({ params: { projectId: 'p1' } }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('runs after JwtOrApiKeyGuard on every Data Engine and vector route', () => {
    for (const ctrl of [DataEngineController, DataVectorController]) {
      expect(Reflect.getMetadata(GUARDS_METADATA, ctrl)).toEqual([JwtOrApiKeyGuard, ProjectMemberGuard]);
      // No handler may replace the class-level guards with its own list.
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        if (name === 'constructor') continue;
        const fn = (ctrl.prototype as any)[name];
        if (typeof fn !== 'function') continue;
        expect(Reflect.getMetadata(GUARDS_METADATA, fn)).toBeUndefined();
      }
    }
  });
});
