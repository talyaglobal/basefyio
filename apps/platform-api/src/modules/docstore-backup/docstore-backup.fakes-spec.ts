/** In-memory stand-ins shared by the document-store backup specs. Named `*-spec.ts` so the build skips it and jest does not run it. */
import { Readable } from 'stream';
import { DocstoreBackupService } from './docstore-backup.service';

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

export function buildService(opts: {
  config: Record<string, unknown>;
  storage?: MemoryStorage;
  redisSet?: 'OK' | null;
}) {
  const storage = opts.storage ?? memoryStorage();
  const redis = fakeRedis(opts.redisSet === undefined ? 'OK' : opts.redisSet);
  const alerts = fakeAlerts();
  const service = new DocstoreBackupService(
    configWith(opts.config) as any,
    storage as any,
    redis.service as any,
    alerts as any,
  );
  return { service, storage, redis, alerts };
}
