// field-crypto reads the key lazily on first use; set it before anything runs.
process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { ImportProcessor } from './import.processor';
import { encryptRequired } from '../../common/crypto/field-crypto';

function setup(run: () => Promise<unknown>) {
  const processor: any = Object.create(ImportProcessor.prototype);
  processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  processor.activity = { append: jest.fn(async () => undefined) };
  processor.importService = { watchJobCancel: () => () => undefined };
  processor.runImport = jest.fn(run);
  const job: any = {
    id: '7',
    data: {
      projectId: 'p1',
      userId: 'u1',
      serviceRoleKey: 'enc:v1:sealed',
      supabaseDatabasePassword: 'enc:v1:sealed2',
      dbPassword: 'enc:v1:sealed3',
      baseUrl: 'https://x.supabase.co',
    },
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
    // SEC-49: the new project's database password goes too.
    expect(data.dbPassword).toBe('');
    expect(data.projectId).toBe('p1');
  });

  it('clears them when the run fails too', async () => {
    const { processor, job } = setup(async () => {
      throw new Error('source refused');
    });
    await expect(processor.process(job)).rejects.toThrow('source refused');
    expect((job.updateData as jest.Mock).mock.calls[0][0].serviceRoleKey).toBe('');
    expect((job.updateData as jest.Mock).mock.calls[0][0].dbPassword).toBe('');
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

describe('the new project\'s database password in the job (SEC-49)', () => {
  const PLAIN = 'project-db-pass-3f9a';

  function run(dbPassword: string) {
    const processor: any = Object.create(ImportProcessor.prototype);
    processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    let seen: any;
    processor.importService = {
      isJobCancelled: () => false,
      watchJobCancel: () => () => undefined,
      runSyncImport: jest.fn(async (_b: string, _h: unknown, project: any) => {
        seen = project;
        throw new Error(`password authentication failed for ${project.dbPassword}`);
      }),
    };
    const job: any = {
      id: '8',
      data: {
        projectId: 'p1', projectName: 'P', baseUrl: 'https://x.example', mode: 'sync',
        serviceRoleKey: encryptRequired('source-key'), dbHost: 'h', dbPort: 5432, dbUser: 'u', dbName: 'd', keycloakRealm: 'r',
        dbPassword,
      },
      updateProgress: jest.fn(async () => undefined),
    };
    return { promise: processor.runImport(job) as Promise<unknown>, seen: () => seen };
  }

  it('is opened in memory from the sealed form and kept out of the failure reason', async () => {
    const sealed = encryptRequired(PLAIN);
    expect(sealed).not.toContain(PLAIN);
    const { promise, seen } = run(sealed);
    const err: any = await promise.catch((e) => e);
    expect(seen().dbPassword).toBe(PLAIN);
    expect(err.message).not.toContain(PLAIN);
  });

  it('a job queued before sealing, with the plain value, still runs', async () => {
    const { promise, seen } = run(PLAIN);
    await promise.catch(() => undefined);
    expect(seen().dbPassword).toBe(PLAIN);
  });
});
