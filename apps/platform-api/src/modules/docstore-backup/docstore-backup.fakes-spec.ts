/** In-memory stand-ins shared by the document-store backup specs. Named `*-spec.ts` so the build skips it and jest does not run it. */
import { Readable } from 'stream';
import { DocstoreBackupService } from './docstore-backup.service';
import { DocstoreBackupOffsiteService, OffsiteConnection, OffsiteRemote } from './docstore-backup-offsite.service';

export interface MemoryStorage {
  objects: Map<string, Buffer>;
  /** Object names in the order they were written. */
  writes: string[];
  ensurePlatformBucket: jest.Mock;
  putPlatformObjectStream(bucket: string, name: string, stream: Readable): Promise<void>;
  getPlatformObject(bucket: string, name: string): Promise<{ stream: Readable; stat: any }>;
  listPlatformObjects(bucket: string, prefix?: string): Promise<{ name: string; size: number; lastModified: Date }[]>;
  removePlatformObject(bucket: string, name: string): Promise<void>;
  buckets: Set<string>;
}

export function memoryStorage(): MemoryStorage {
  const objects = new Map<string, Buffer>();
  const writes: string[] = [];
  const buckets = new Set<string>();
  const k = (bucket: string, name: string) => `${bucket}|${name}`;
  return {
    objects,
    writes,
    buckets,
    ensurePlatformBucket: jest.fn(async () => undefined),
    async putPlatformObjectStream(bucket, name, stream) {
      buckets.add(bucket);
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(Buffer.from(c));
      objects.set(k(bucket, name), Buffer.concat(chunks));
      writes.push(name);
    },
    async getPlatformObject(bucket, name) {
      const buf = objects.get(k(bucket, name));
      if (!buf) throw Object.assign(new Error('NoSuchKey'), { code: 'NoSuchKey' });
      return { stream: Readable.from([buf]), stat: { size: buf.length } };
    },
    async listPlatformObjects(bucket, prefix = '') {
      return [...objects.keys()]
        .filter((key) => key.startsWith(`${bucket}|${prefix}`))
        .map((key) => ({ name: key.slice(bucket.length + 1), size: objects.get(key)!.length, lastModified: new Date() }));
    },
    async removePlatformObject(bucket, name) {
      objects.delete(k(bucket, name));
    },
  };
}

export function fakeRedis(setResult: 'OK' | null = 'OK') {
  const client = { set: jest.fn(async () => setResult), eval: jest.fn(async () => 1) };
  return { client, service: { getDurableClient: () => client } };
}

export function fakeAlerts() {
  return { raise: jest.fn(async () => undefined), resolve: jest.fn(async () => ({ resolved: 0 })) };
}

export function configWith(values: Record<string, unknown>) {
  return { get: (key: string) => values[key] };
}

export interface MemoryRemote extends OffsiteRemote {
  objects: Map<string, { body: Buffer; meta: Record<string, string> }>;
  /** Keys in the order they were written / removed. */
  puts: string[];
  removes: string[];
  /** Fail the put of any key that matches. */
  failPut?: (key: string) => boolean;
  /** Store one byte less than was sent for any key that matches (a corrupt remote). */
  dropByte?: (key: string) => boolean;
  failList?: boolean;
  failRemove?: boolean;
}

export function memoryRemote(): MemoryRemote {
  const r: MemoryRemote = {
    objects: new Map(),
    puts: [],
    removes: [],
    async list(prefix) {
      if (r.failList) throw new Error('AccessDenied');
      return [...r.objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([name, o]) => ({ name, size: o.body.length }));
    },
    async put(key, body, size, meta) {
      const chunks: Buffer[] = [];
      for await (const c of body) chunks.push(Buffer.from(c));
      if (r.failPut?.(key)) throw new Error('connect ETIMEDOUT');
      let buf = Buffer.concat(chunks);
      if (buf.length !== size) throw new Error(`size mismatch ${buf.length} != ${size}`);
      if (r.dropByte?.(key)) buf = buf.subarray(0, buf.length - 1);
      r.objects.set(key, { body: buf, meta: { ...meta } });
      r.puts.push(key);
    },
    async stat(key) {
      const o = r.objects.get(key);
      if (!o) throw Object.assign(new Error('NotFound'), { code: 'NotFound' });
      const metaData: Record<string, string> = {};
      for (const [k, v] of Object.entries(o.meta)) {
        if (k.startsWith('x-amz-meta-')) metaData[k.slice('x-amz-meta-'.length)] = v;
      }
      return { size: o.body.length, metaData };
    },
    async remove(key) {
      if (r.failRemove) throw new Error('AccessDenied');
      r.objects.delete(key);
      r.removes.push(key);
    },
  };
  return r;
}

export function offsiteWith(
  storage: MemoryStorage,
  alerts: ReturnType<typeof fakeAlerts>,
  connection: OffsiteConnection = { kind: 'disabled' },
) {
  const offsite = new DocstoreBackupOffsiteService(storage as any, alerts as any);
  offsite.connect = () => connection;
  return offsite;
}

export function buildService(opts: {
  config: Record<string, unknown>;
  storage?: MemoryStorage;
  redisSet?: 'OK' | null;
  offsite?: OffsiteConnection;
}) {
  const storage = opts.storage ?? memoryStorage();
  const redis = fakeRedis(opts.redisSet === undefined ? 'OK' : opts.redisSet);
  const alerts = fakeAlerts();
  const offsite = offsiteWith(storage, alerts, opts.offsite);
  const service = new DocstoreBackupService(
    configWith(opts.config) as any,
    storage as any,
    redis.service as any,
    alerts as any,
    offsite,
  );
  return { service, storage, redis, alerts, offsite };
}
