import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AgentCreationService } from './agent-creation.service';
import { isUniqueViolation } from './agent-creation.repository';

const duplicate = () => Object.assign(new Error('Failed query'), { cause: { code: '23505' } });

function world(o: { member?: boolean; project?: boolean } = {}) {
  const prisma: any = {
    project: { findFirst: jest.fn(async () => (o.project === false ? null : { id: 'p1', teamId: 't1' })) },
    teamMember: { findUnique: jest.fn(async () => (o.member === false ? null : { id: 'm1' })) },
  };
  const repo: any = {
    getAgent: jest.fn(async () => ({ id: 'a1' })),
    getAgentBySlug: jest.fn(async () => null),
    createAgent: jest.fn(async (i: any) => ({ id: 'a1', ...i })),
    patchAgent: jest.fn(async () => undefined),
    nextVersionNumber: jest.fn(async () => 1),
    createVersion: jest.fn(async (i: any) => ({ id: `v${i.version}`, ...i })),
    getRun: jest.fn(async () => ({ id: 'r1', agentId: 'a1', status: 'running' })),
    finishRun: jest.fn(async () => true),
  };
  const activity: any = { append: jest.fn(async () => undefined) };
  return { service: new AgentCreationService(prisma, repo, activity), prisma, repo, activity };
}

const agent = { name: 'Helper', slug: 'helper' } as any;
const version = { systemPrompt: 'be brief', model: 'm' } as any;

describe('who may use the agents of a project', () => {
  it('refuses a person who is not on the team, before anything is read or written', async () => {
    const w = world({ member: false });
    await expect(w.service.createAgent('p1', 'u1', agent)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(w.service.createVersion('p1', 'u1', 'a1', version)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(w.service.cancelRun('p1', 'u1', 'a1', 'r1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(w.repo.getAgent).not.toHaveBeenCalled();
    expect(w.repo.createAgent).not.toHaveBeenCalled();
    expect(w.repo.finishRun).not.toHaveBeenCalled();
  });

  it('answers 404 for a project that is not active and for an agent of another project', async () => {
    await expect(world({ project: false }).service.listTools('p1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    const w = world();
    w.repo.getAgent.mockResolvedValue(null);
    await expect(w.service.createVersion('p1', 'u1', 'other', version)).rejects.toBeInstanceOf(NotFoundException);
    expect(w.repo.createVersion).not.toHaveBeenCalled();
  });
});

describe('two requests at the same time', () => {
  it('answers 409 when another request takes the slug between the check and the insert', async () => {
    const w = world();
    w.repo.createAgent.mockRejectedValue(duplicate());
    await expect(w.service.createAgent('p1', 'u1', agent)).rejects.toBeInstanceOf(ConflictException);
    expect(w.activity.append).not.toHaveBeenCalled();
  });

  it('takes the next version number when the first one was just used', async () => {
    const w = world();
    w.repo.nextVersionNumber.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    w.repo.createVersion.mockRejectedValueOnce(duplicate());
    const saved = await w.service.createVersion('p1', 'u1', 'a1', version);
    expect(saved.version).toBe(3);
    expect(w.repo.patchAgent).toHaveBeenCalledWith('p1', 'a1', { currentVersionId: 'v3' });
  });

  it('gives up with 409 instead of trying for ever, and passes any other error on at once', async () => {
    const w = world();
    w.repo.createVersion.mockRejectedValue(duplicate());
    await expect(w.service.createVersion('p1', 'u1', 'a1', version)).rejects.toBeInstanceOf(ConflictException);
    expect(w.repo.createVersion).toHaveBeenCalledTimes(5);

    const broken = world();
    broken.repo.createVersion.mockRejectedValue(new Error('connection lost'));
    await expect(broken.service.createVersion('p1', 'u1', 'a1', version)).rejects.toThrow('connection lost');
    expect(broken.repo.createVersion).toHaveBeenCalledTimes(1);
  });

  it('knows a duplicate with and without the wrapper of the query builder', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation(duplicate())).toBe(true);
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});

describe('cancelling a run', () => {
  it('cancels a run that is going', async () => {
    const w = world();
    await expect(w.service.cancelRun('p1', 'u1', 'a1', 'r1')).resolves.toEqual({ runId: 'r1', status: 'cancelled' });
    expect(w.repo.finishRun).toHaveBeenCalledWith('r1', { status: 'cancelled' });
  });

  it('says so when the run ended while the cancel was on its way', async () => {
    const w = world();
    w.repo.finishRun.mockResolvedValue(false);
    await expect(w.service.cancelRun('p1', 'u1', 'a1', 'r1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not find a run through another agent', async () => {
    const w = world();
    await expect(w.service.cancelRun('p1', 'u1', 'a2', 'r1')).rejects.toBeInstanceOf(NotFoundException);
    expect(w.repo.finishRun).not.toHaveBeenCalled();
  });
});
