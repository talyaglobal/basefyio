import { Logger } from '@nestjs/common';
import { auditFunctions, recordFunctionsActivity } from './functions-audit';

describe('Functions in the project activity log', () => {
  const logger = new Logger('test');
  const make = () => {
    const activity = jest.fn().mockResolvedValue({});
    const audit = jest.fn().mockResolvedValue({});
    return { activity, audit, prisma: { projectActivityLog: { create: activity }, auditLog: { create: audit } } as any };
  };

  it('writes an activity row next to the audit row', async () => {
    const { prisma, activity, audit } = make();
    await auditFunctions(prisma, logger, { userId: 'u1', via: 'session', action: 'functions.deploy', projectId: 'p1', metadata: { slug: 'hello' } });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(activity).toHaveBeenCalledTimes(1);
    const data = activity.mock.calls[0][0].data;
    expect(data).toMatchObject({ projectId: 'p1', userId: 'u1', kind: 'functions.deploy', title: 'Function deployed: hello' });
  });

  it('records schedules, and marks a failed deploy', async () => {
    const { prisma, activity } = make();
    await auditFunctions(prisma, logger, { userId: 'u1', via: 'session', action: 'functions.schedule_create', projectId: 'p1', metadata: { function: 'cron-fn' } });
    await recordFunctionsActivity(prisma, logger, { userId: 'u1', kind: 'functions.deploy', projectId: 'p1', success: false, metadata: { slug: 'x' } });
    expect(activity.mock.calls[0][0].data.title).toBe('Function schedule added: cron-fn');
    expect(activity.mock.calls[1][0].data.title).toBe('Function deployed: x (failed)');
  });

  it('skips platform-level actions and never throws', async () => {
    const { prisma, activity } = make();
    await auditFunctions(prisma, logger, { userId: 'u1', via: 'root', action: 'functions.default_on_for_new_projects', projectId: null });
    await auditFunctions(prisma, logger, { userId: 'u1', via: 'root', action: 'functions.events_retry', projectId: 'p1' });
    expect(activity).not.toHaveBeenCalled();
    await expect(auditFunctions({} as any, logger, { userId: 'u1', via: 'session', action: 'functions.deploy', projectId: 'p1' })).resolves.toBeUndefined();
  });
});
