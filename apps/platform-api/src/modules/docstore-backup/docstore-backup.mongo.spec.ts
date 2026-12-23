/**
 * Document-store backup against a real MongoDB. Skipped unless MONGO_TEST_URL is
 * set; CI runs it with the mongo:7.0.35 service container (standalone), where the
 * run takes the plain-read path and the manifest says `consistent: false`. Against
 * a replica set (MONGO_TEST_URL pointing at one) the snapshot path runs and the
 * manifest says `consistent: true`.
 *
 * The produced `.bson.gz` is decoded and compared, document by document and
 * byte for byte, with what the server returns for the same collection.
 */
import { gunzipSync } from 'zlib';
import { BSON, MongoClient } from 'mongodb';
import { DOCSTORE_BACKUP_BUCKET, manifestKey } from './docstore-backup-layout';
import { buildService } from './docstore-backup.fakes-spec';

const URL = process.env.MONGO_TEST_URL;
const describeReal = URL ? describe : describe.skip;

const DB = `basefyio_docstore_backup_test_${process.pid}_${Date.now()}`;

/** Split a concatenation of BSON documents into one buffer per document. */
function splitFrames(body: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let at = 0;
  while (at < body.length) {
    const len = body.readInt32LE(at);
    out.push(body.subarray(at, at + len));
    at += len;
  }
  return out;
}

describeReal('Document-store backup on a real MongoDB', () => {
  jest.setTimeout(120_000);
  let client: MongoClient;
  let replicated = false;

  beforeAll(async () => {
    client = new MongoClient(URL as string);
    await client.connect();
    const hello = await client.db('admin').command({ hello: 1 });
    replicated = Boolean(hello.setName);
    const db = client.db(DB);
    const records = db.collection('projects');
    const vector = BSON.Binary.fromFloat32Array(new Float32Array([0.25, -1.5, 3.125, 0]));
    const docs = Array.from({ length: 250 }, (_, i) => ({
      envelope: { projectId: `p${i % 3}`, entity: 'notes', status: 'active' },
      data: { title: `note ${i}`, n: i, when: new Date(Date.UTC(2026, 0, 1 + (i % 28))), big: BSON.Long.fromNumber(2 ** 40 + i) },
      ...(i % 5 === 0 ? { vector: { v: vector, model: 'test' } } : {}),
    }));
    await records.insertMany(docs);
    await records.createIndex({ 'envelope.projectId': 1, 'envelope.entity': 1 }, { name: 'tenant_entity' });
    await db.createCollection('empty_one');
  });

  afterAll(async () => {
    await client?.db(DB).dropDatabase().catch(() => undefined);
    await client?.close();
  });

  it('a collection deleted during the run is left out, the others are backed up', async () => {
    const db = client.db(DB);
    await db.collection('a_deleted').insertOne({ x: 1 });
    const { service, storage, alerts } = buildService({
      config: { 'dataEngine.provider': 'mongodb', 'dataEngine.connectionString': URL, 'dataEngine.container': DB },
    });
    const put = storage.putPlatformObjectStream.bind(storage);
    storage.putPlatformObjectStream = async (bucket, name, stream) => {
      await put(bucket, name, stream);
      if (name.includes('a_deleted.bson')) await db.collection('a_deleted').drop();
    };
    const names = (await service.run()).collections.map((c) => c.name);
    expect(names).toContain('projects');
    expect(names).not.toContain('a_deleted');
    expect([...storage.objects.keys()].filter((k) => k.includes('a_deleted'))).toEqual([]);
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('writes a backup mongorestore can read, identical to the source', async () => {
    const { service, storage, alerts } = buildService({
      config: {
        'dataEngine.provider': 'mongodb',
        'dataEngine.connectionString': URL,
        'dataEngine.container': DB,
      },
    });

    const manifest = await service.run();
    expect(alerts.raise).not.toHaveBeenCalled();
    expect(manifest.database).toBe(DB);
    expect(manifest.mongoVersion).toMatch(/^\d+\.\d+/);
    expect(manifest.consistent).toBe(replicated);
    if (replicated) expect(manifest.atClusterTime?.t).toBeGreaterThan(0);
    else expect(manifest.fallbackReason).toMatch(/not a replica set/);
    expect(storage.writes[storage.writes.length - 1]).toBe(manifestKey(manifest.id));
    expect(manifest.collections.map((c) => [c.name, c.documents])).toEqual([
      ['empty_one', 0],
      ['projects', 250],
    ]);

    const entry = manifest.collections.find((c) => c.name === 'projects')!;
    const body = gunzipSync(storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${entry.key}`)!);
    const backedUp = splitFrames(body);
    expect(backedUp).toHaveLength(250);

    const source = new Map<string, Buffer>();
    for await (const raw of client.db(DB).collection('projects').find({}, { raw: true }) as AsyncIterable<unknown>) {
      const buf = Buffer.from(raw as Buffer);
      source.set(String(BSON.deserialize(buf)._id), buf);
    }
    for (const doc of backedUp) {
      const decoded = BSON.deserialize(doc);
      expect(Buffer.compare(doc, source.get(String(decoded._id))!)).toBe(0);
    }
    const withVector = backedUp.map((d) => BSON.deserialize(d, { promoteBuffers: false })).find((d) => d.vector);
    expect(withVector!.vector.v.sub_type).toBe(9);
    expect(Array.from(withVector!.vector.v.toFloat32Array())).toEqual([0.25, -1.5, 3.125, 0]);

    const metadata = BSON.EJSON.parse(
      gunzipSync(storage.objects.get(`${DOCSTORE_BACKUP_BUCKET}|${entry.metadataKey}`)!).toString('utf8'),
    ) as any;
    expect(metadata.collectionName).toBe('projects');
    expect(metadata.type).toBe('collection');
    expect(metadata.uuid).toMatch(/^[0-9a-f]{32}$/);
    expect(metadata.indexes.map((i: any) => i.name).sort()).toEqual(['_id_', 'tenant_entity']);
    expect(metadata.indexes.find((i: any) => i.name === 'tenant_entity').key).toEqual({
      'envelope.projectId': 1,
      'envelope.entity': 1,
    });

    const listed = await service.list();
    expect(listed[0]).toEqual(
      expect.objectContaining({ id: manifest.id, consistent: replicated }),
    );
  });
});
