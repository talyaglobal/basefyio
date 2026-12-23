import { Readable } from 'stream';
import { FINAL_DUMP_BUCKET, computeClusterOf, takeFinalDump } from './compute-lifecycle';
import { PgToolError } from './pitr-cluster/pg-stream';
import { createDecryptStream, encryptedSize, parseBackupKey, resetBackupKeyCache } from './backups/backup-crypto';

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

describe('takeFinalDump: streamed, never on the pod disk', () => {
  const login = { host: HOST, port: 5432, user: 'postgres', password: 'adminpw' };
  const input = { projectId: ID, teamId: 't1', dbName: 'kb_shop', login, secrets: ['project-pw'] };

  /** pg_dump that writes `chunks` to stdout, handed to the sink like the real runner does. */
  const pgDump = (chunks: string[]) =>
    jest.fn(async (_cmd: string, _args: string[], o: { env: NodeJS.ProcessEnv; sink?: (s: Readable) => Promise<void> }) => {
      await o.sink!(Readable.from(chunks.map((c) => Buffer.from(c))));
      return { stdout: '', stderr: '' };
    });

  function storage(storedSize?: (written: number) => number | null) {
    const objects = new Map<string, Buffer>();
    return {
      objects,
      ensurePlatformBucket: jest.fn(async () => undefined),
      putPlatformObjectStream: jest.fn(async (_b: string, key: string, stream: Readable) => {
        const parts: Buffer[] = [];
        for await (const c of stream) parts.push(Buffer.from(c));
        objects.set(key, Buffer.concat(parts));
      }),
      statObjectIn: jest.fn(async (_b: string, key: string) => {
        const n = objects.get(key)?.length ?? 0;
        const size = storedSize ? storedSize(n) : n;
        return size === null ? null : { size };
      }),
      removePlatformObject: jest.fn(async (_b: string, key: string) => {
        objects.delete(key);
      }),
    };
  }

  describe('review 2, item 2: timeout and no unverified object left behind', () => {
    it('pg_dump runs with a timeout: 2 h by default, COMPUTE_FINAL_DUMP_TIMEOUT_MS when set', async () => {
      const prev = process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS;
      try {
        delete process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS;
        const run = pgDump(['PGDMP']);
        await takeFinalDump(storage(), input, run as any);
        expect((run.mock.calls[0] as any)[2].timeoutMs).toBe(2 * 60 * 60 * 1000);
        process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS = '60000';
        const run2 = pgDump(['PGDMP']);
        await takeFinalDump(storage(), input, run2 as any);
        expect((run2.mock.calls[0] as any)[2].timeoutMs).toBe(60000);
      } finally {
        if (prev === undefined) delete process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS;
        else process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS = prev;
      }
    });

    it('a pg_dump that dies or times out after writing part of the stream: the partial object is removed', async () => {
      const st = storage();
      const dying = jest.fn(async (_c: string, _a: string[], o: any) => {
        await o.sink(Readable.from([Buffer.from('PGDMP-half')]));
        throw new PgToolError('pg_dump', null as any, 'timed out');
      });
      await expect(takeFinalDump(st, input, dying as any)).rejects.toThrow(/final dump of kb_shop failed/);
      expect(st.removePlatformObject).toHaveBeenCalledTimes(1);
      expect(st.objects.size).toBe(0);
    });

    it('a size mismatch or an empty dump: the object is removed too, and the error still surfaces', async () => {
      const mismatch = storage((n) => n - 1);
      await expect(takeFinalDump(mismatch, input, pgDump(['PGDMP']) as any)).rejects.toThrow(/could not be read back/);
      expect(mismatch.removePlatformObject).toHaveBeenCalledTimes(1);
      expect(mismatch.objects.size).toBe(0);
      const empty = storage();
      await expect(takeFinalDump(empty, input, pgDump([]) as any)).rejects.toThrow(/is empty/);
      expect(empty.removePlatformObject).toHaveBeenCalledTimes(1);
    });

    it('a failing removal is only logged; the dump error is what the purge sees', async () => {
      const st = storage((n) => n - 1);
      st.removePlatformObject.mockRejectedValueOnce(new Error('s3 down'));
      const log = jest.fn();
      await expect(takeFinalDump(st, input, pgDump(['PGDMP']) as any, undefined, log)).rejects.toThrow(/could not be read back/);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/could not remove .*s3 down/));
    });

    it('a verified dump is kept', async () => {
      const st = storage();
      await takeFinalDump(st, input, pgDump(['PGDMP']) as any);
      expect(st.removePlatformObject).not.toHaveBeenCalled();
      expect(st.objects.size).toBe(1);
    });
  });

  it('pg_dump stdout goes straight to object storage (no -f file), with the admin login only in the environment', async () => {
    const run = pgDump(['PGDMP', '-body-']);
    const st = storage();
    const out = await takeFinalDump(st, input, run as any, new Date('2026-12-19T10:00:00Z'));
    const [cmd, args, opts] = run.mock.calls[0] as any;
    expect(cmd).toBe('pg_dump');
    expect(args).not.toContain('-f');
    expect(args).toEqual(expect.arrayContaining(['--host', HOST, '--username', 'postgres', '--dbname', 'kb_shop', '--format=custom']));
    expect(args.join(' ')).not.toContain('adminpw');
    expect(opts.env.PGPASSWORD).toBe('adminpw');
    expect(out).toEqual({ bucket: FINAL_DUMP_BUCKET, key: `t1/${ID}/2026-12-19T10-00-00-000Z-kb_shop.dump`, size: 11, encrypted: false });
    expect(st.objects.get(out.key)!.toString()).toBe('PGDMP-body-');
    expect(st.ensurePlatformBucket).toHaveBeenCalledWith(FINAL_DUMP_BUCKET);
  });

  it('the stored object must have exactly the bytes that were streamed', async () => {
    await expect(takeFinalDump(storage((n) => n - 1), input, pgDump(['PGDMP']) as any)).rejects.toThrow(/could not be read back/);
    await expect(takeFinalDump(storage(() => null), input, pgDump(['PGDMP']) as any)).rejects.toThrow(/could not be read back/);
  });

  it('an empty dump or a pg_dump failure fails it, without the passwords in the message', async () => {
    await expect(takeFinalDump(storage(), input, pgDump([]) as any)).rejects.toThrow(/is empty/);
    const failing = jest.fn(async () => {
      throw new PgToolError('pg_dump', 1, 'password authentication failed for adminpw / project-pw');
    });
    const err = await takeFinalDump(storage(), input, failing as any).catch((e) => e);
    expect(String(err.message)).toMatch(/final dump of kb_shop failed/);
    expect(String(err.message)).not.toContain('adminpw');
    expect(String(err.message)).not.toContain('project-pw');
  });

  it('with BACKUP_ENC_KEY the stream is encrypted on the way and the stored size is the encrypted one', async () => {
    const raw = Buffer.alloc(32, 7).toString('base64');
    const prev = process.env.BACKUP_ENC_KEY;
    process.env.BACKUP_ENC_KEY = raw;
    resetBackupKeyCache();
    try {
      const st = storage();
      const out = await takeFinalDump(st, input, pgDump(['PGDMP', '-body-']) as any);
      expect(out.encrypted).toBe(true);
      expect(out.key.endsWith('.dump.enc')).toBe(true);
      expect(out.size).toBe(encryptedSize(11));
      const parts: Buffer[] = [];
      for await (const c of Readable.from([st.objects.get(out.key)!]).pipe(createDecryptStream(parseBackupKey(raw)!))) parts.push(c);
      expect(Buffer.concat(parts).toString()).toBe('PGDMP-body-');
    } finally {
      if (prev === undefined) delete process.env.BACKUP_ENC_KEY;
      else process.env.BACKUP_ENC_KEY = prev;
      resetBackupKeyCache();
    }
  });
});
