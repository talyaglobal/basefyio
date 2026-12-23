import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { createHash, randomBytes } from 'crypto';
import { Readable, Transform, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip, createGzip, gzipSync } from 'zlib';
import { BSON, MongoClient } from 'mongodb';
import type { ClientSession, Db } from 'mongodb';
import { StorageService } from '../storage/storage.service';
import { RedisService } from '../redis/redis.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { BsonFrameCounter } from './bson-frames';
import { DocstoreBackupOffsiteService } from './docstore-backup-offsite.service';
import {
  DOCSTORE_BACKUP_BUCKET,
  DocstoreBackupManifest,
  ManifestCollection,
  collectionKeys,
  docstoreDatabaseName,
  manifestKey,
  runIdFor,
  runIdTime,
  selectRunsToDelete,
  summariseRuns,
} from './docstore-backup-layout';

export const DOCSTORE_BACKUP_FAILED = 'docstore_backup_failed';
export const DOCSTORE_BACKUP_STALE = 'docstore_backup_stale';
export const DOCSTORE_BACKUP_LOCK_KEY = 'basefyio:docstore-backup:lock';

/** The lease is renewed while a run lasts; a crashed holder frees it after this. */
const LOCK_TTL_MS = 10 * 60 * 1000;
const STALE_AFTER_MS = 36 * 60 * 60 * 1000;

const RENEW_IF_OWNED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;
const RELEASE_IF_OWNED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/**
 * Server answers that mean "no snapshot read here", as opposed to a real failure:
 * SnapshotTooOld (239), SnapshotUnavailable (246), InvalidOptions (72),
 * IllegalOperation (20), NotAReplicaSet (123), OperationNotSupportedInTransaction (263).
 */
const SNAPSHOT_REFUSED_CODES = new Set([20, 72, 123, 239, 246, 263]);

export interface DocstoreBackupSettings {
  enabled: boolean;
  retentionDays: number;
}

export function readDocstoreBackupSettings(env: NodeJS.ProcessEnv): DocstoreBackupSettings {
  const enabled = (env.DOCSTORE_BACKUP_ENABLED ?? '').trim().toLowerCase() !== 'false';
  const raw = Number.parseInt((env.DOCSTORE_BACKUP_RETENTION_DAYS ?? '').trim(), 10);
  const retentionDays = Number.isFinite(raw) ? Math.max(1, raw) : 14;
  return { enabled, retentionDays };
}

export interface BackupListItem {
  id: string;
  startedAt: string;
  finishedAt: string;
  consistent: boolean;
  collections: { name: string; documents: number; bytes: number }[];
  /** Copied to the off-site bucket; null when off-site copies are not configured. */
  offsite: boolean | null;
}

class SnapshotRefused extends Error {}

/** Minimal surface of a MongoDB client this service uses (a real MongoClient satisfies it). */
type BackupMongoClient = Pick<MongoClient, 'connect' | 'db' | 'startSession' | 'close'>;

/**
 * Nightly backup of the Data Engine's MongoDB database into the platform object
 * store, as files a stock `mongorestore --gzip` reads.
 *
 * Every collection is read at one cluster time (a snapshot session) where the
 * server supports it, streamed through gzip into a multipart upload, then read
 * back and counted before the run counts as a backup. One run at a time across
 * replicas: the cron runs on the elected scheduler leader only, and a Redis
 * lease also covers manual runs and a Redis-down fallback where both replicas
 * run their jobs.
 */
/** MongoDB's answer for a collection that does not exist (any more). */
const NAMESPACE_NOT_FOUND = 26;

@Injectable()
export class DocstoreBackupService {
  private readonly logger = new Logger(DocstoreBackupService.name);
  private running = false;

  /** Replaced in tests. */
  createClient: (uri: string) => BackupMongoClient = (uri) =>
    new MongoClient(uri, { appName: 'basefyio-docstore-backup', serverSelectionTimeoutMS: 15_000 });
  now: () => Date = () => new Date();

  constructor(
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    private readonly redis: RedisService,
    private readonly alerts: PlatformAlertsService,
    private readonly offsite: DocstoreBackupOffsiteService,
  ) {}

  settings(): DocstoreBackupSettings {
    return readDocstoreBackupSettings(process.env);
  }

  /** The Data Engine's own MongoDB settings; null when the document store is not MongoDB. */
  target(): { uri: string; database: string } | null {
    if (this.config.get<string>('dataEngine.provider') !== 'mongodb') return null;
    return {
      uri: this.config.get<string>('dataEngine.connectionString') || 'mongodb://localhost:27017',
      database: docstoreDatabaseName(this.config.get<string>('dataEngine.container') || 'basefyio-apps'),
    };
  }

  // ── Schedule ──────────────────────────────────────────────────────────────

  @Cron('30 2 * * *', { timeZone: 'UTC' })
  async scheduledRun(): Promise<void> {
    if (!this.settings().enabled || !this.target()) return;
    try {
      await this.run();
    } catch (err: any) {
      if (err instanceof ConflictException) {
        this.logger.warn('Document-store backup already running elsewhere; skipping this run');
        return;
      }
      // run() has raised the alert already.
    }
  }

  /** Hourly: no complete backup within 36 h is an alert; none at all starts one. */
  @Cron('15 * * * *', { timeZone: 'UTC' })
  async checkFreshness(): Promise<void> {
    if (!this.settings().enabled || !this.target()) return;
    let newest: number | null;
    try {
      const runs = summariseRuns((await this.listObjects('')).map((o) => o.name)).filter((r) => r.complete);
      newest = runs[0]?.time ?? null;
    } catch (err: any) {
      await this.alerts.raise({
        kind: DOCSTORE_BACKUP_STALE,
        severity: 'critical',
        title: 'Document-store backups cannot be listed',
        detail: `The backup bucket ${DOCSTORE_BACKUP_BUCKET} could not be read: ${err.message}`,
      });
      return;
    }
    if (newest === null) {
      // First start on an installation without backups: make one instead of alerting.
      if (!this.running) await this.scheduledRun();
      return;
    }
    const age = this.now().getTime() - newest;
    if (age <= STALE_AFTER_MS) {
      await this.alerts.resolve(DOCSTORE_BACKUP_STALE);
    } else {
      await this.raiseStale(age, newest);
    }
    // Heals a copy that the nightly run missed (remote down, timeout, restart).
    if (!this.running) await this.copyOffsite();
  }

  private async raiseStale(age: number, newest: number): Promise<void> {
    await this.alerts.raise({
      kind: DOCSTORE_BACKUP_STALE,
      severity: 'critical',
      title: 'Document-store backup is stale',
      detail:
        `The newest complete backup of the document store is ${Math.round(age / 3_600_000)} hours old ` +
        '(limit 36). Check the docstore backup logs and run one from the console.',
      metadata: { newestBackupAt: new Date(newest).toISOString() },
    });
  }

  // ── Operator surface ──────────────────────────────────────────────────────

  async list(): Promise<BackupListItem[]> {
    const runs = summariseRuns((await this.listObjects('')).map((o) => o.name)).filter((r) => r.complete);
    let remote: Set<string> | null = null;
    let remoteUnknown = false;
    try {
      remote = await this.offsite.remoteCompleteRuns();
    } catch (err: any) {
      // Unknown is shown as "not copied": nothing claims an off-site copy it cannot see.
      remoteUnknown = true;
      this.logger.warn(`Off-site bucket could not be listed: ${err.message}`);
    }
    const out: BackupListItem[] = [];
    for (const run of runs) {
      try {
        const m = await this.readManifest(run.id);
        out.push({
          id: m.id,
          startedAt: m.startedAt,
          finishedAt: m.finishedAt,
          consistent: m.consistent,
          collections: m.collections.map((c) => ({ name: c.name, documents: c.documents, bytes: c.bytes })),
          offsite: remoteUnknown ? false : remote ? remote.has(m.id) : null,
        });
      } catch (err: any) {
        this.logger.warn(`Unreadable manifest in run ${run.id}: ${err.message}`);
      }
    }
    return out;
  }

  /**
   * One backup run: dump, verify, retention. Throws ConflictException when a
   * run is already in progress, BadRequestException when MongoDB is not the
   * document store; any other failure raises `docstore_backup_failed`.
   */
  async run(): Promise<DocstoreBackupManifest> {
    const target = this.target();
    if (!target) {
      throw new BadRequestException('The document store is not MongoDB (DATA_ENGINE_PROVIDER), so there is nothing to back up');
    }
    if (this.running) throw new ConflictException('A document-store backup is already running');
    this.running = true;
    let lease: { release: () => Promise<void> } | null = null;
    try {
      lease = await this.acquireLease();
      if (!lease) throw new ConflictException('A document-store backup is already running');
      const manifest = await this.backupAndVerify(target.uri, target.database);
      const removed = await this.applyRetention(manifest.id);
      this.logger.log(
        `Document-store backup ${manifest.id}: ${manifest.collections.length} collection(s), ` +
          `${manifest.collections.reduce((n, c) => n + c.documents, 0)} document(s), ` +
          `consistent=${manifest.consistent}, removed ${removed} old run(s)`,
      );
      await this.alerts.resolve(DOCSTORE_BACKUP_FAILED);
      // After the local run is verified and resolved: a failed copy cannot fail or remove it.
      await this.copyOffsite();
      return manifest;
    } catch (err: any) {
      if (err instanceof ConflictException) throw err;
      this.logger.error(`Document-store backup failed: ${err.message}`);
      await this.alerts.raise({
        kind: DOCSTORE_BACKUP_FAILED,
        severity: 'critical',
        title: 'Document-store backup failed',
        detail:
          `The nightly backup of the MongoDB document store did not complete: ${err.message}. ` +
          'Customer records and vectors are not covered until a run succeeds.',
        metadata: { error: String(err.message).slice(0, 500) },
      });
      throw err;
    } finally {
      this.running = false;
      if (lease) await lease.release().catch(() => undefined);
    }
  }

  /** Off-site copy of the complete runs; never throws (failures raise their own alert). */
  private async copyOffsite(): Promise<void> {
    try {
      await this.offsite.sync(this.settings().retentionDays, this.now());
    } catch (err: any) {
      this.logger.error(`Document-store off-site copy failed: ${err?.message}`);
    }
  }

  // ── Lease ─────────────────────────────────────────────────────────────────

  /**
   * A Redis lease, renewed while the run lasts. When Redis cannot be reached the
   * run goes ahead on the in-process guard alone: a duplicate backup is better
   * than a missed one (the same choice as CRON_LEADER_WHEN_REDIS_DOWN=run).
   */
  private async acquireLease(): Promise<{ release: () => Promise<void> } | null> {
    const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
    let client: any;
    try {
      client = this.redis.getDurableClient();
      const res = await client.set(DOCSTORE_BACKUP_LOCK_KEY, token, 'PX', LOCK_TTL_MS, 'NX');
      if (res !== 'OK') return null;
    } catch (err: any) {
      this.logger.warn(`Backup lease not available (${err.message}); running on the local guard only`);
      return { release: async () => undefined };
    }
    const timer = setInterval(() => {
      client.eval(RENEW_IF_OWNED, 1, DOCSTORE_BACKUP_LOCK_KEY, token, LOCK_TTL_MS).catch(() => undefined);
    }, LOCK_TTL_MS / 3);
    timer.unref?.();
    return {
      release: async () => {
        clearInterval(timer);
        await client.eval(RELEASE_IF_OWNED, 1, DOCSTORE_BACKUP_LOCK_KEY, token);
      },
    };
  }

  // ── Backup ────────────────────────────────────────────────────────────────

  private async backupAndVerify(uri: string, database: string): Promise<DocstoreBackupManifest> {
    const started = this.now();
    const id = runIdFor(started);
    await this.storage.ensurePlatformBucket(DOCSTORE_BACKUP_BUCKET);

    const client = this.createClient(uri);
    await client.connect();
    try {
      const db = client.db(database);
      const admin = client.db('admin');
      const build = await admin.command({ buildInfo: 1 });
      const hello = await admin.command({ hello: 1 });
      const replicated = Boolean(hello.setName) || hello.msg === 'isdbgrid';

      const infos = (await db.listCollections({}, { nameOnly: false }).toArray()).filter(
        (c: any) => (c.type ?? 'collection') === 'collection' && !String(c.name).startsWith('system.'),
      );
      infos.sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));

      let consistent = false;
      let fallbackReason: string | undefined;
      let atClusterTime: { t: number; i: number } | undefined;
      let collections: ManifestCollection[] | null = null;

      if (replicated) {
        const session = client.startSession({ snapshot: true });
        try {
          collections = await this.dumpAll(db, infos, id, database, session);
          consistent = true;
          const ts: any = (session as any).snapshotTime;
          if (ts && typeof ts.getHighBits === 'function') {
            atClusterTime = { t: ts.getHighBits(), i: ts.getLowBits() };
          }
        } catch (err: any) {
          if (!(err instanceof SnapshotRefused)) throw err;
          fallbackReason = err.message;
          this.logger.warn(`Snapshot read refused (${err.message}); backing up with plain reads`);
        } finally {
          await session.endSession().catch(() => undefined);
        }
      } else {
        fallbackReason = 'the server is not a replica set; snapshot reads are not available';
      }
      // Same keys as the refused attempt, so its partial objects are overwritten.
      if (!collections) collections = await this.dumpAll(db, infos, id, database, undefined);

      const manifest: DocstoreBackupManifest = {
        format: 1,
        id,
        startedAt: started.toISOString(),
        finishedAt: this.now().toISOString(),
        mongoVersion: String(build.version ?? 'unknown'),
        database,
        consistent,
        ...(atClusterTime ? { atClusterTime } : {}),
        ...(fallbackReason ? { fallbackReason } : {}),
        collections,
      };

      // The manifest goes last: until it exists the run is incomplete.
      await this.storage.putPlatformObjectStream(
        DOCSTORE_BACKUP_BUCKET,
        manifestKey(id),
        Readable.from([Buffer.from(JSON.stringify(manifest, null, 2))]),
        'application/json',
      );

      try {
        await this.verify(manifest);
      } catch (err) {
        // A run that does not read back is not a backup: drop its manifest.
        await this.storage.removePlatformObject(DOCSTORE_BACKUP_BUCKET, manifestKey(id)).catch(() => undefined);
        throw err;
      }
      return manifest;
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private async dumpAll(
    db: Db,
    infos: any[],
    runId: string,
    database: string,
    session: ClientSession | undefined,
  ): Promise<ManifestCollection[]> {
    const out: ManifestCollection[] = [];
    for (const info of infos) {
      const name = String(info.name);
      const { key, metadataKey } = collectionKeys(runId, database, name);
      const written = await this.snapshotGuard(session, () => this.dumpCollection(db, name, key, session));
      try {
        await this.writeMetadata(db, info, metadataKey);
      } catch (err: any) {
        // Deleted while the run was going on (an entity or a project was removed): the rest is still backed up.
        if (err?.code !== NAMESPACE_NOT_FOUND) throw err;
        this.logger.warn(`Collection ${name} was deleted during the backup; it is left out`);
        await this.storage.removePlatformObject(DOCSTORE_BACKUP_BUCKET, key).catch(() => undefined);
        continue;
      }
      out.push({ name, documents: written.documents, bytes: written.bytes, sha256: written.sha256, key, metadataKey });
    }
    return out;
  }

  /** Turn a snapshot refusal into SnapshotRefused; anything else passes through. */
  private async snapshotGuard<T>(session: ClientSession | undefined, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err: any) {
      if (session && (SNAPSHOT_REFUSED_CODES.has(Number(err?.code)) || /snapshot/i.test(String(err?.message)))) {
        throw new SnapshotRefused(`${err.codeName ?? err.code ?? 'error'}: ${err.message}`);
      }
      throw err;
    }
  }

  /** cursor (raw BSON) → gzip → hash/count → multipart upload; nothing is held whole. */
  private async dumpCollection(
    db: Db,
    name: string,
    key: string,
    session: ClientSession | undefined,
  ): Promise<{ documents: number; bytes: number; sha256: string }> {
    const cursor = db.collection(name).find({}, { raw: true, batchSize: 1000, ...(session ? { session } : {}) });
    let documents = 0;
    let bytes = 0;
    const hash = createHash('sha256');
    async function* rawDocuments() {
      for await (const doc of cursor as AsyncIterable<unknown>) {
        documents += 1;
        yield doc as Buffer;
      }
    }
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        bytes += chunk.length;
        cb(null, chunk);
      },
    });
    try {
      const piped = pipeline(Readable.from(rawDocuments(), { objectMode: false }), createGzip(), tap);
      const uploaded = this.storage.putPlatformObjectStream(DOCSTORE_BACKUP_BUCKET, key, tap, 'application/gzip');
      // A failed read destroys the streams; the upload is not awaited past that.
      uploaded.catch(() => undefined);
      await Promise.all([piped, uploaded]);
    } finally {
      await cursor.close().catch(() => undefined);
    }
    return { documents, bytes, sha256: hash.digest('hex') };
  }

  /** `<collection>.metadata.json.gz` in mongodump's shape (canonical Extended JSON). */
  private async writeMetadata(db: Db, info: any, metadataKey: string): Promise<void> {
    const indexes = await db.collection(String(info.name)).listIndexes().toArray();
    const uuid = info.info?.uuid;
    const metadata = {
      indexes,
      ...(uuid && typeof uuid.toString === 'function' ? { uuid: uuid.toString('hex') } : {}),
      collectionName: String(info.name),
      type: 'collection',
      options: info.options ?? {},
    };
    const json = BSON.EJSON.stringify(metadata, { relaxed: false });
    // A few index definitions: small enough to compress in one piece.
    await this.storage.putPlatformObjectStream(
      DOCSTORE_BACKUP_BUCKET,
      metadataKey,
      Readable.from([gzipSync(Buffer.from(json))]),
      'application/gzip',
    );
  }

  // ── Verification ──────────────────────────────────────────────────────────

  /** Read the manifest and every collection back; counts, sizes and hashes must match. */
  private async verify(written: DocstoreBackupManifest): Promise<void> {
    const manifest = await this.readManifest(written.id);
    if (manifest.collections.length !== written.collections.length) {
      throw new Error(`manifest read back lists ${manifest.collections.length} collections, ${written.collections.length} written`);
    }
    for (const c of manifest.collections) {
      const { stream } = await this.storage.getPlatformObject(DOCSTORE_BACKUP_BUCKET, c.key);
      const hash = createHash('sha256');
      let bytes = 0;
      const counter = new BsonFrameCounter();
      await pipeline(
        stream,
        new Transform({
          transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            bytes += chunk.length;
            cb(null, chunk);
          },
        }),
        createGunzip(),
        new Writable({
          write(chunk: Buffer, _enc, cb) {
            try {
              counter.push(chunk);
              cb();
            } catch (err: any) {
              cb(err);
            }
          },
        }),
      );
      const documents = counter.end();
      const sha256 = hash.digest('hex');
      if (documents !== c.documents || bytes !== c.bytes || sha256 !== c.sha256) {
        throw new Error(
          `verification of ${c.name} failed: read back ${documents} documents / ${bytes} bytes, ` +
            `manifest says ${c.documents} / ${c.bytes}${sha256 !== c.sha256 ? ' (checksum differs)' : ''}`,
        );
      }
    }
  }

  // ── Retention ─────────────────────────────────────────────────────────────

  private async applyRetention(keep: string): Promise<number> {
    const objects = await this.listObjects('');
    const runs = summariseRuns(objects.map((o) => o.name));
    const doomed = selectRunsToDelete(runs, this.now().getTime(), this.settings().retentionDays, keep);
    for (const id of doomed) {
      // The manifest goes first, so a half-deleted run is never listed as a backup.
      const names = objects.map((o) => o.name).filter((n) => n.startsWith(`${id}/`));
      names.sort((a, b) => (a === manifestKey(id) ? -1 : b === manifestKey(id) ? 1 : 0));
      for (const name of names) await this.storage.removePlatformObject(DOCSTORE_BACKUP_BUCKET, name);
    }
    return doomed.length;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async listObjects(prefix: string) {
    try {
      return await this.storage.listPlatformObjects(DOCSTORE_BACKUP_BUCKET, prefix);
    } catch (err: any) {
      if (err?.code === 'NoSuchBucket') return [];
      throw err;
    }
  }

  private async readManifest(id: string): Promise<DocstoreBackupManifest> {
    if (runIdTime(id) === null) throw new Error(`not a backup id: ${id}`);
    const { stream } = await this.storage.getPlatformObject(DOCSTORE_BACKUP_BUCKET, manifestKey(id));
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as DocstoreBackupManifest;
    if (parsed.id !== id || !Array.isArray(parsed.collections)) throw new Error(`manifest of ${id} is malformed`);
    return parsed;
  }
}
