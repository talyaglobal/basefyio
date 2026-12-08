import { SupabaseImportService } from './supabase-import.service';

/**
 * Security audit 2026-12-08 (projects/supabase-import-job-status-unbound): the import job
 * status (and the event stream built on it) answered any signed-in user who knew a job id,
 * disclosing another tenant's table names, row counts and imported emails. It now answers
 * only the user who started the job or a member of the job's project team, and a stranger
 * gets the same "not found" as for an unknown id.
 */
function build(opts: { jobUserId?: string; projectTeamId?: string | null; members?: string[] }) {
  const svc: any = Object.create(SupabaseImportService.prototype);
  svc.ensureImportQueueRunning = jest.fn(async () => undefined);
  const job = {
    id: '42',
    data: { projectId: 'p1', userId: opts.jobUserId },
    progress: { database: { tables: 3 } },
    returnvalue: { database: { tables: 3 } },
    failedReason: undefined,
    getState: jest.fn(async () => 'completed'),
  };
  svc.importQueue = { getJob: jest.fn(async (id: string) => (id === '42' ? job : null)) };
  svc.prisma = {
    project: {
      findUnique: jest.fn(async () =>
        opts.projectTeamId === null ? null : { teamId: opts.projectTeamId ?? 't1' },
      ),
    },
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) =>
        (opts.members ?? []).includes(where.teamId_userId.userId) ? { role: 'MEMBER' } : null,
      ),
    },
  };
  return svc as SupabaseImportService;
}

describe('SupabaseImportService.getJobStatus ownership', () => {
  it('answers null (not found) to a user outside the job project team', async () => {
    const svc = build({ jobUserId: 'owner', members: ['owner'] });
    await expect(svc.getJobStatus('42', 'stranger')).resolves.toBeNull();
  });

  it('answers null for an unknown job', async () => {
    const svc = build({ members: ['owner'] });
    await expect(svc.getJobStatus('999', 'owner')).resolves.toBeNull();
  });

  it('answers a member of the project team', async () => {
    const svc = build({ jobUserId: 'someone-else', members: ['teammate'] });
    await expect(svc.getJobStatus('42', 'teammate')).resolves.toMatchObject({ id: '42', state: 'completed' });
  });

  it('answers the user who started the job even after its project row is gone (failed import)', async () => {
    const svc = build({ jobUserId: 'owner', projectTeamId: null, members: [] });
    await expect(svc.getJobStatus('42', 'owner')).resolves.toMatchObject({ id: '42' });
  });
});
