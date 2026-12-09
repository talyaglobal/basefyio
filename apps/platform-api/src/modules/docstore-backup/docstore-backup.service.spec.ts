import { BadRequestException, ConflictException } from '@nestjs/common';
import { gunzipSync } from 'zlib';
import { BSON } from 'mongodb';
import { countBsonDocuments } from './bson-frames';
import { DOCSTORE_BACKUP_BUCKET, manifestKey, runIdFor } from './docstore-backup-layout';
import { DOCSTORE_BACKUP_FAILED, DOCSTORE_BACKUP_STALE, readDocstoreBackupSettings } from './docstore-backup.service';
import { buildService, memoryRemote } from './docstore-backup.fakes-spec';
import { DOCSTORE_BACKUP_OFFSITE_FAILED, OffsiteConnection } from './docstore-backup-offsite.service';

const MONGO = {
  'dataEngine.provider': 'mongodb',
  'dataEngine.connectionString': 'mongodb://fake',
  'dataEngine.container': 'basefyio-apps',
};

/** A MongoDB client double: collections of plain documents, raw cursors, optional snapshot refusal. */
function fakeMongo(
  collections: Record<string, Record<string, unknown>[]>,
  opts: { replicated?: boolean; refuseSnapshot?: boolean; onFind?: () => Promise<void> } = {},
) {
  const sessions: any[] = [];
  return {
    sessions,
    client: {
      connect: async () => undefined,
      close: async () => undefined,
      startSession: (o: any) => {
        const s = { options: o, endSession: async () => undefined };
        sessions.push(s);
        return s;
      },
      db: (name: string) =>
        name === 'admin'
          ? {
              command: async (cmd: any) =>
                cmd.buildInfo ? { version: '7.0.35' } : opts.replicated ? { setName: 'rs0' } : { isWritablePrimary: true },
            }
          : {
              listCollections: () => ({
                toArray: async () =>
                  Object.keys(collections).map((n) => ({ name: n, type: 'collection', options: {}, info: {} })),
              }),
              collection: (n: string) => ({
                find: (_q: unknown, o: any) => {
                  if (o?.session && opts.refuseSnapshot) {
                    return {
                      [Symbol.asyncIterator]: async function* () {
                        throw Object.assign(new Error('Read timestamp is older than the snapshot window'), {
                          code: 239,
                          codeName: 'SnapshotTooOld',
                        });
                      },
                      close: async () => undefined,
                    };
                  }
                  const docs = collections[n].map((d) => Buffer.from(BSON.serialize(d)));
                  return {
                    [Symbol.asyncIterator]: async function* () {
                      if (opts.onFind) await opts.onFind();
                      yield* docs;
                    },
                    close: async () => undefined,
                  };
                },
                listIndexes: () => ({ toArray: async () => [{ v: 2, key: { _id: 1 }, name: '_id_' }] }),
              }),
            },
    },
  };
}

const NOW = new Date('2026-11-28T02:30:00.000Z');

function setup(
  opts: Parameters<typeof fakeMongo>[1] & { redisSet?: 'OK' | null; config?: Record<string, unknown>; offsite?: OffsiteConnection } = {},
) {
  const built = buildService({ config: opts.config ?? MONGO, redisSet: opts.redisSet, offsite: opts.offsite });
  const mongo = fakeMongo({ projects: [{ _id: 1, a: 'x' }, { _id: 2, b: [1, 2] }], logs: [] }, opts);
  built.service.createClient = () => mongo.client as any;
  built.service.now = () => NOW;
  return { ...built, mongo };
}

describe('DocstoreBackupService', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('reads its settings: on by default, 14 days, at least one day', () => {
    expect(readDocstoreBackupSettings({})).toEqual({ enabled: true, retentionDays: 14 });
    expect(readDocstoreBackupSettings({ DOCSTORE_BACKUP_ENABLED: 'false', DOCSTORE_BACKUP_RETENTION_DAYS: '0' })).toEqual({
      enabled: false,
      retentionDays: 1,
    });
    expect(readDocstoreBackupSettings({ DOCSTORE_BACKUP_RETENTION_DAYS: 'x' }).retentionDays).toBe(14);
  });

  it('writes every collection in mongodump format and the manifest last', async () => {
    const { service, storage, alerts } = setup({ replicated: true });
    const manifest = await service.run();
    const id = runIdFor(NOW);

    expect(storage.writes[storage.writes.length - 1]).toBe(manifestKey(id));
    expect(storage.writes).toEqual([
      `${id}/basefyio-apps/logs.bson.gz`,
      `${id}/basefyio-apps/logs.metadata.json.gz`,
      `${id}/basefyio-apps/projects.bson.gz`,
      `${id}/basefyio-apps/projects.metadata.json.gz`,
      manifestKey(id),
    ]);
    expect([...storage.buckets]).toEqual([DOCSTORE_BACKUP_BUCKET]);
    expect(manifest.consistent).toBe(true);
    expect(manifest.collections.map((c) => [c.name, c.documents])).toEqual([
      ['logs', 0],
      ['projects', 2],
    ]);
    const body = storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${id}/basefyio-apps/projects.bson.gz`)!;
    expect(countBsonDocuments(gunzipSync(body))).toBe(2);
    expect(manifest.collections[1].bytes).toBe(body.length);
    const meta = JSON.parse(
      gunzipSync(storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${id}/basefyio-apps/projects.metadata.json.gz`)!).toString(),
    );
    expect(meta.collectionName).toBe('projects');
    expect(meta.indexes[0].name).toBe('_id_');
    expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_FAILED);
    expect(alerts.raise).not.toHaveBeenCalled();
    expect(await service.list()).toEqual([
      expect.objectContaining({ id, consistent: true, collections: expect.arrayContaining([{ name: 'projects', documents: 2, bytes: body.length }]), offsite: null }),
    ]);
  });

  it('falls back to plain reads, marked inconsistent, when the server refuses a snapshot', async () => {
    const { service } = setup({ replicated: true, refuseSnapshot: true });
    const manifest = await service.run();
    expect(manifest.consistent).toBe(false);
    expect(manifest.fallbackReason).toMatch(/SnapshotTooOld/);
    expect(manifest.collections.find((c) => c.name === 'projects')!.documents).toBe(2);
  });

  it('does not try a snapshot on a standalone server', async () => {
    const { service, mongo } = setup({ replicated: false });
    const manifest = await service.run();
    expect(manifest.consistent).toBe(false);
    expect(mongo.sessions).toHaveLength(0);
  });

  it('refuses a second run while the lease is held by another replica', async () => {
    const { service, storage } = setup({ redisSet: null });
    await expect(service.run()).rejects.toBeInstanceOf(ConflictException);
    expect(storage.writes).toEqual([]);
  });

  it('refuses a second run in the same process', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { service, redis } = setup({ replicated: true, onFind: () => gate });
    const first = service.run();
    await new Promise((r) => setImmediate(r));
    await expect(service.run()).rejects.toBeInstanceOf(ConflictException);
    release();
    await first;
    // The lease is taken with NX and released afterwards.
    expect(redis.client.set).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'PX', expect.any(Number), 'NX');
    expect(redis.client.eval).toHaveBeenCalled();
  });

  it('fails the run, drops the manifest and raises the alert when the read-back does not match', async () => {
    const { service, storage, alerts } = setup({ replicated: true });
    const id = runIdFor(NOW);
    const put = storage.putPlatformObjectStream.bind(storage);
    storage.putPlatformObjectStream = async (bucket, name, stream) => {
      await put(bucket, name, stream);
      if (name.endsWith('projects.bson.gz')) {
        const k = `${bucket}|${name}`;
        storage.objects.set(k, storage.objects.get(k)!.subarray(0, 12)); // a cut-off object
      }
    };
    await expect(service.run()).rejects.toThrow();
    expect(storage.objects.has(`${DOCSTORE_BACKUP_BUCKET}|${manifestKey(id)}`)).toBe(false);
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: DOCSTORE_BACKUP_FAILED, severity: 'critical' }));
    expect(alerts.resolve).not.toHaveBeenCalledWith(DOCSTORE_BACKUP_FAILED);
    expect(await service.list()).toEqual([]);
  });

  it('removes old runs after a success and leaves foreign objects alone', async () => {
    const { service, storage } = setup({ replicated: true });
    const old = runIdFor(new Date(NOW.getTime() - 20 * 86_400_000));
    storage.objects.set(`${DOCSTORE_BACKUP_BUCKET}|${old}/basefyio-apps/projects.bson.gz`, Buffer.from('x'));
    storage.objects.set(`${DOCSTORE_BACKUP_BUCKET}|${old}/manifest.json`, Buffer.from('{}'));
    storage.objects.set(`${DOCSTORE_BACKUP_BUCKET}|README.txt`, Buffer.from('keep'));
    await service.run();
    expect([...storage.objects.keys()].some((k) => k.includes(old))).toBe(false);
    expect(storage.objects.has(`${DOCSTORE_BACKUP_BUCKET}|README.txt`)).toBe(true);
  });

  it('is a no-op on schedule when the document store is not MongoDB or the backup is off', async () => {
    const notMongo = setup({ config: { 'dataEngine.provider': 'postgres' } });
    await notMongo.service.scheduledRun();
    expect(notMongo.storage.writes).toEqual([]);
    await expect(notMongo.service.run()).rejects.toBeInstanceOf(BadRequestException);

    process.env.DOCSTORE_BACKUP_ENABLED = 'false';
    const off = setup({ replicated: true });
    await off.service.scheduledRun();
    await off.service.checkFreshness();
    expect(off.storage.writes).toEqual([]);
  });

  it('starts a first backup when none exists and alerts when the newest is older than 36 hours', async () => {
    const { service, storage, alerts } = setup({ replicated: true });
    await service.checkFreshness();
    expect(storage.writes).toContain(manifestKey(runIdFor(NOW)));

    service.now = () => new Date(NOW.getTime() + 37 * 3_600_000);
    await service.checkFreshness();
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: DOCSTORE_BACKUP_STALE }));

    service.now = () => new Date(NOW.getTime() + 3_600_000);
    await service.checkFreshness();
    expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_STALE);
  });

  describe('off-site copy', () => {
    const ROOT = 'basefyio/docstore/';
    const connection = (remote: ReturnType<typeof memoryRemote>): OffsiteConnection => ({
      kind: 'enabled',
      target: { remote, root: ROOT, key: null, timeoutMs: 10_000 },
    });

    it('copies the verified run and lists it as off-site', async () => {
      const remote = memoryRemote();
      const { service, alerts } = setup({ replicated: true, offsite: connection(remote) });
      const manifest = await service.run();
      expect(remote.puts[remote.puts.length - 1]).toBe(`${ROOT}${manifestKey(manifest.id)}`);
      expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_OFFSITE_FAILED);
      expect(await service.list()).toEqual([expect.objectContaining({ id: manifest.id, offsite: true })]);
    });

    it('a failed copy neither fails nor removes the local backup, and the hourly check heals it', async () => {
      const remote = memoryRemote();
      remote.failPut = () => true;
      const { service, storage, alerts } = setup({ replicated: true, offsite: connection(remote) });
      const manifest = await service.run();
      expect(storage.objects.has(`${DOCSTORE_BACKUP_BUCKET}|${manifestKey(manifest.id)}`)).toBe(true);
      expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: DOCSTORE_BACKUP_OFFSITE_FAILED, severity: 'critical' }));
      expect(alerts.raise).not.toHaveBeenCalledWith(expect.objectContaining({ kind: DOCSTORE_BACKUP_FAILED }));
      expect(await service.list()).toEqual([expect.objectContaining({ id: manifest.id, offsite: false })]);

      remote.failPut = undefined;
      alerts.resolve.mockClear();
      await service.checkFreshness();
      expect(remote.objects.has(`${ROOT}${manifestKey(manifest.id)}`)).toBe(true);
      expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_OFFSITE_FAILED);
    });

    it('shows offsite=false, not an error, when the remote cannot be listed', async () => {
      const remote = memoryRemote();
      const { service } = setup({ replicated: true, offsite: connection(remote) });
      await service.run();
      remote.failList = true;
      expect(await service.list()).toEqual([expect.objectContaining({ offsite: false })]);
    });
  });
});
