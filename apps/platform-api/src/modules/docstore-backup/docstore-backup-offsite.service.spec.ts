import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { createDecryptStream, encryptedSize } from '../projects/backups/backup-crypto';
import { DOCSTORE_BACKUP_BUCKET, manifestKey } from './docstore-backup-layout';
import { DOCSTORE_BACKUP_OFFSITE_FAILED, OffsiteConnection } from './docstore-backup-offsite.service';
import { MemoryRemote, fakeAlerts, memoryRemote, memoryStorage, offsiteWith } from './docstore-backup.fakes-spec';

const ROOT = 'basefyio/docstore/';
const NOW = new Date('2026-11-29T03:00:00.000Z');
const OLD = '2026-11-01T023000Z'; // 28 days before NOW
const NEW = '2026-11-28T023000Z';

/** A complete local run: two data objects and a manifest. */
function putRun(storage: ReturnType<typeof memoryStorage>, id: string, opts: { complete?: boolean } = {}) {
  const set = (name: string, body: Buffer) => storage.objects.set(`${DOCSTORE_BACKUP_BUCKET}|${name}`, body);
  set(`${id}/basefyio-apps/projects.bson.gz`, randomBytes(300));
  set(`${id}/basefyio-apps/projects.metadata.json.gz`, randomBytes(40));
  if (opts.complete !== false) set(manifestKey(id), Buffer.from(JSON.stringify({ id })));
}

function setup(opts: { key?: Buffer | null; remote?: MemoryRemote } = {}) {
  const storage = memoryStorage();
  const alerts = fakeAlerts();
  const remote = opts.remote ?? memoryRemote();
  const connection: OffsiteConnection = {
    kind: 'enabled',
    target: { remote, root: ROOT, key: opts.key ?? null, timeoutMs: 10_000 },
  };
  const offsite = offsiteWith(storage, alerts, connection);
  return { storage, alerts, remote, offsite };
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

describe('DocstoreBackupOffsiteService', () => {
  it('is a silent no-op when off-site copies are not configured or misconfigured', async () => {
    for (const kind of ['disabled', 'misconfigured'] as const) {
      const storage = memoryStorage();
      putRun(storage, NEW);
      const alerts = fakeAlerts();
      const offsite = offsiteWith(storage, alerts, { kind });
      expect((await offsite.sync(14, NOW)).status).toBe(kind);
      expect(await offsite.remoteCompleteRuns()).toBeNull();
      expect(alerts.raise).not.toHaveBeenCalled();
      expect(alerts.resolve).not.toHaveBeenCalled();
    }
  });

  it('copies only complete runs the remote lacks, data objects first and the manifest last', async () => {
    const { storage, remote, offsite, alerts } = setup();
    putRun(storage, NEW);
    putRun(storage, '2026-11-27T023000Z');
    putRun(storage, '2026-11-26T023000Z', { complete: false });
    // Already off-site: must not be uploaded again.
    for (const [k, v] of storage.objects) {
      const name = k.slice(DOCSTORE_BACKUP_BUCKET.length + 1);
      if (name.startsWith('2026-11-27T023000Z/')) remote.objects.set(`${ROOT}${name}`, { body: v, meta: {} });
    }

    const report = await offsite.sync(14, NOW);
    expect(report).toEqual(expect.objectContaining({ status: 'done', copiedRuns: [NEW], alreadyPresent: 1 }));
    expect(remote.puts).toEqual([
      `${ROOT}${NEW}/basefyio-apps/projects.bson.gz`,
      `${ROOT}${NEW}/basefyio-apps/projects.metadata.json.gz`,
      `${ROOT}${manifestKey(NEW)}`,
    ]);
    expect(remote.objects.get(`${ROOT}${NEW}/basefyio-apps/projects.bson.gz`)!.body).toEqual(
      storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${NEW}/basefyio-apps/projects.bson.gz`),
    );
    expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_OFFSITE_FAILED);
    expect(await offsite.remoteCompleteRuns()).toEqual(new Set([NEW, '2026-11-27T023000Z']));

    remote.puts.length = 0;
    await offsite.sync(14, NOW);
    expect(remote.puts).toEqual([]);
  });

  it('heals a half-copied run: keeps what arrived intact, replaces what did not, then writes the manifest', async () => {
    const { storage, remote, offsite } = setup();
    putRun(storage, NEW);
    const bson = `${NEW}/basefyio-apps/projects.bson.gz`;
    const meta = `${NEW}/basefyio-apps/projects.metadata.json.gz`;
    remote.objects.set(`${ROOT}${bson}`, { body: storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${bson}`)!, meta: {} });
    remote.objects.set(`${ROOT}${meta}`, { body: Buffer.from('partial'), meta: {} });

    expect((await offsite.sync(14, NOW)).status).toBe('done');
    expect(remote.puts).toEqual([`${ROOT}${meta}`, `${ROOT}${manifestKey(NEW)}`]);
    expect(await offsite.remoteCompleteRuns()).toEqual(new Set([NEW]));
  });

  it('raises the alert and leaves the local run intact when an upload fails or reads back wrong', async () => {
    const { storage, remote, offsite, alerts } = setup();
    putRun(storage, NEW);
    const before = new Map(storage.objects);
    remote.failPut = (k) => k.endsWith('metadata.json.gz');

    const report = await offsite.sync(14, NOW);
    expect(report.status).toBe('failed');
    expect(report.failedRuns.map((f) => f.id)).toEqual([NEW]);
    expect(remote.objects.has(`${ROOT}${manifestKey(NEW)}`)).toBe(false);
    expect(storage.objects).toEqual(before);
    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({ kind: DOCSTORE_BACKUP_OFFSITE_FAILED, severity: 'critical' }),
    );

    // A remote that stores fewer bytes than were sent is a failed copy too.
    remote.failPut = undefined;
    remote.dropByte = (k) => k.endsWith('metadata.json.gz');
    expect((await offsite.sync(14, NOW)).status).toBe('failed');
    expect(remote.objects.has(`${ROOT}${manifestKey(NEW)}`)).toBe(false);

    // The next complete copy clears it.
    remote.dropByte = undefined;
    alerts.resolve.mockClear();
    expect((await offsite.sync(14, NOW)).status).toBe('done');
    expect(alerts.resolve).toHaveBeenCalledWith(DOCSTORE_BACKUP_OFFSITE_FAILED);
  });

  it('raises the alert when the remote cannot be listed, without touching anything', async () => {
    const { storage, remote, offsite, alerts } = setup();
    putRun(storage, NEW);
    remote.failList = true;
    expect((await offsite.sync(14, NOW)).status).toBe('failed');
    expect(remote.puts).toEqual([]);
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: DOCSTORE_BACKUP_OFFSITE_FAILED }));
  });

  it('applies retention to remote runs only inside the docstore prefix, manifest first', async () => {
    const { storage, remote, offsite } = setup();
    putRun(storage, NEW);
    const foreign = [
      'basefyio/auto-backups/p1/2026-10-01.tar.gz.enc',
      'basefyio/pitr/_cluster/wal/000001',
      'basefyio/2026-11-01T023000Z/manifest.json',
      'other/docstore/2026-11-01T023000Z/manifest.json',
      `${ROOT}notes.txt`,
    ];
    for (const k of foreign) remote.objects.set(k, { body: Buffer.from('x'), meta: {} });
    remote.objects.set(`${ROOT}${OLD}/basefyio-apps/projects.bson.gz`, { body: Buffer.from('old'), meta: {} });
    remote.objects.set(`${ROOT}${manifestKey(OLD)}`, { body: Buffer.from('{}'), meta: {} });

    const report = await offsite.sync(14, NOW);
    expect(report.removedRuns).toEqual([OLD]);
    expect(remote.removes).toEqual([`${ROOT}${manifestKey(OLD)}`, `${ROOT}${OLD}/basefyio-apps/projects.bson.gz`]);
    for (const k of foreign) expect(remote.objects.has(k)).toBe(true);
    expect(remote.removes.every((k) => k.startsWith(ROOT))).toBe(true);
  });

  it('keeps the newest complete remote run whatever its age, and logs a refused delete without alerting', async () => {
    const { remote, offsite, alerts } = setup();
    remote.objects.set(`${ROOT}${manifestKey(OLD)}`, { body: Buffer.from('{}'), meta: {} });
    remote.objects.set(`${ROOT}${manifestKey('2026-10-01T023000Z')}`, { body: Buffer.from('{}'), meta: {} });

    remote.failRemove = true;
    expect((await offsite.sync(14, NOW)).removedRuns).toEqual([]);
    expect(alerts.raise).not.toHaveBeenCalled();

    remote.failRemove = false;
    expect((await offsite.sync(14, NOW)).removedRuns).toEqual(['2026-10-01T023000Z']);
    expect(remote.objects.has(`${ROOT}${manifestKey(OLD)}`)).toBe(true);
  });

  it('encrypts with BACKUP_ENC_KEY in the archive format, with the .enc suffix, and counts .enc runs as copies', async () => {
    const key = randomBytes(32);
    const { storage, remote, offsite } = setup({ key });
    putRun(storage, NEW);
    await offsite.sync(14, NOW);

    const bson = `${NEW}/basefyio-apps/projects.bson.gz`;
    const stored = remote.objects.get(`${ROOT}${bson}.enc`)!;
    const plain = storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${bson}`)!;
    expect(stored.body.length).toBe(encryptedSize(plain.length));
    expect(stored.meta['x-amz-meta-bf-enc']).toBe('aes-256-gcm-v1');
    expect(await readAll(Readable.from([stored.body]).pipe(createDecryptStream(key)))).toEqual(plain);
    expect(remote.objects.has(`${ROOT}${manifestKey(NEW)}.enc`)).toBe(true);
    expect(await offsite.remoteCompleteRuns()).toEqual(new Set([NEW]));

    remote.puts.length = 0;
    await offsite.sync(14, NOW);
    expect(remote.puts).toEqual([]);
  });
});
