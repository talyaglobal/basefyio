jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { ImportProcessor } from './import.processor';

function setup(run: () => Promise<unknown>) {
  const processor: any = Object.create(ImportProcessor.prototype);
  processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  processor.activity = { append: jest.fn(async () => undefined) };
  processor.runImport = jest.fn(run);
  const job: any = {
    id: '7',
    data: { projectId: 'p1', userId: 'u1', serviceRoleKey: 'enc:v1:sealed', supabaseDatabasePassword: 'enc:v1:sealed2', baseUrl: 'https://x.supabase.co' },
    updateData: jest.fn(async () => undefined),
  };
  return { processor, job };
}

describe('import job credentials', () => {
  it('clears the source credentials from the job once the run finishes', async () => {
    const { processor, job } = setup(async () => ({ ok: true }));
    await processor.process(job);
    expect(job.updateData).toHaveBeenCalledTimes(1);
    const data = (job.updateData as jest.Mock).mock.calls[0][0];
    expect(data.serviceRoleKey).toBe('');
    expect(data.supabaseDatabasePassword).toBeUndefined();
    expect(data.projectId).toBe('p1');
  });

  it('clears them when the run fails too', async () => {
    const { processor, job } = setup(async () => {
      throw new Error('source refused');
    });
    await expect(processor.process(job)).rejects.toThrow('source refused');
    expect((job.updateData as jest.Mock).mock.calls[0][0].serviceRoleKey).toBe('');
  });

  it('does not fail the job when clearing is not possible', async () => {
    const { processor, job } = setup(async () => ({ ok: true }));
    job.updateData = jest.fn(async () => {
      throw new Error('redis down');
    });
    await expect(processor.process(job)).resolves.toEqual({ ok: true });
    expect(processor.logger.warn).toHaveBeenCalled();
  });
});
