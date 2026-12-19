import { writeFileSync } from 'fs';
import { FINAL_DUMP_BUCKET, computeClusterOf, takeFinalDump } from './compute-lifecycle';

const ID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const HOST = 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc';

describe('computeClusterOf', () => {
  it('null for the shared cluster, a Docker container and an empty host', () => {
    for (const dbHost of ['postgres', 'pg-rw.basefyio-data.svc', 'bf-pg-shop', null, undefined, '']) {
      expect(computeClusterOf({ id: ID, dbHost })).toBeNull();
    }
  });

  it('the cluster of the project for its own instance host', () => {
    expect(computeClusterOf({ id: ID, dbHost: HOST })).toBe('p-0f1e2d3c4b5a');
  });

  it('refuses a compute host that belongs to another project', () => {
    expect(() => computeClusterOf({ id: ID, dbHost: 'p-aaaaaaaaaaaa-rw.basefyio-compute.svc' })).toThrow(/not this project/);
  });
});

describe('takeFinalDump', () => {
  const login = { host: HOST, port: 5432, user: 'postgres', password: 'adminpw' };
  const input = { projectId: ID, teamId: 't1', dbName: 'kb_shop', login, secrets: ['pw'] };
  const writeDump = (content: string) =>
    jest.fn(async (_file: string, args: string[]) => {
      writeFileSync(args[args.indexOf('-f') + 1], content);
    });

  it('dumps with the instance admin login (password only in the environment), uploads and reads it back', async () => {
    const run = writeDump('CREATE TABLE t();\n');
    const uploaded: string[] = [];
    const storage = {
      uploadPlatformFileFromPath: jest.fn(async (_b: string, key: string) => {
        uploaded.push(key);
        return { size: 18 };
      }),
      statObjectIn: jest.fn(async () => ({ size: 18 })),
    };
    const out = await takeFinalDump(storage, input, run as any, new Date('2026-12-19T10:00:00Z'));
    const [file, args, opts] = run.mock.calls[0] as any;
    expect(file).toBe('pg_dump');
    expect(args).toEqual(expect.arrayContaining(['--host', HOST, '--username', 'postgres', '--dbname', 'kb_shop']));
    expect(args.join(' ')).not.toContain('adminpw');
    expect(opts.env.PGPASSWORD).toBe('adminpw');
    expect(out).toEqual({ bucket: FINAL_DUMP_BUCKET, key: `t1/${ID}/2026-12-19T10-00-00-000Z-kb_shop.sql`, size: 18, encrypted: false });
    expect(storage.statObjectIn).toHaveBeenCalledWith(FINAL_DUMP_BUCKET, uploaded[0]);
  });

  it('an object that cannot be read back with the same size fails the purge', async () => {
    const storage = { uploadPlatformFileFromPath: jest.fn(async () => ({ size: 18 })), statObjectIn: jest.fn(async () => ({ size: 3 })) };
    await expect(takeFinalDump(storage, input, writeDump('CREATE TABLE t();\n') as any)).rejects.toThrow(/could not be read back/);
    storage.statObjectIn.mockResolvedValueOnce(null as any);
    await expect(takeFinalDump(storage, input, writeDump('CREATE TABLE t();\n') as any)).rejects.toThrow(/could not be read back/);
  });

  it('an empty dump or a pg_dump failure fails it, without the passwords in the message', async () => {
    const storage = { uploadPlatformFileFromPath: jest.fn(), statObjectIn: jest.fn() };
    await expect(takeFinalDump(storage, input, writeDump('') as any)).rejects.toThrow(/is empty/);
    const failing = jest.fn(async () => {
      throw Object.assign(new Error('pg_dump: error: password authentication failed for adminpw / pw'), { stderr: 'adminpw pw' });
    });
    const err = await takeFinalDump(storage, input, failing as any).catch((e) => e);
    expect(String(err.message)).toMatch(/final dump of kb_shop failed/);
    expect(String(err.message)).not.toContain('adminpw');
    expect(storage.uploadPlatformFileFromPath).not.toHaveBeenCalled();
  });
});
