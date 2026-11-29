import { Injectable, Logger } from '@nestjs/common';
import { Readable, Transform, pipeline as pipelineCb } from 'stream';
import type * as Minio from 'minio';
import { StorageService } from '../storage/storage.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { ENCRYPTED_SUFFIX, createEncryptStream, encryptedSize } from '../projects/backups/backup-crypto';
import { createOffsiteClient, loadOffsiteSetup } from '../projects/backups/backup-offsite.service';
import {
  DOCSTORE_BACKUP_BUCKET,
  RunSummary,
  manifestKey,
  selectRunsToDelete,
  summariseRuns,
} from './docstore-backup-layout';

export const DOCSTORE_BACKUP_OFFSITE_FAILED = 'docstore_backup_offsite_failed';
/** Everything this copier writes, reads or deletes lives under `<BACKUP_S3_PREFIX>docstore/`. */
export const REMOTE_DOCSTORE_DIR = 'docstore/';

/** The few S3 operations the copier needs; a Minio client satisfies it through {@link minioRemote}. */
export interface OffsiteRemote {
  list(prefix: string): Promise<{ name: string; size: number }[]>;
  put(key: string, body: Readable, size: number, meta: Record<string, string>): Promise<void>;
  stat(key: string): Promise<{ size: number; metaData: Record<string, unknown> }>;
  remove(key: string): Promise<void>;
}

export function minioRemote(client: Minio.Client, bucket: string): OffsiteRemote {
  return {
    list: (prefix) =>
      new Promise((resolve, reject) => {
        const out: { name: string; size: number }[] = [];
        const stream = client.listObjectsV2(bucket, prefix, true);
        stream.on('data', (o: { name?: string; size?: number }) => {
          if (o.name) out.push({ name: o.name, size: o.size ?? 0 });
        });
        stream.on('error', reject);
        stream.on('end', () => resolve(out));
      }),
    put: async (key, body, size, meta) => {
      await client.putObject(bucket, key, body, size, meta);
    },
    stat: async (key) => {
      const st = await client.statObject(bucket, key);
      return { size: st.size, metaData: (st as any).metaData ?? {} };
    },
    remove: (key) => client.removeObject(bucket, key),
  };
}

export interface DocstoreOffsiteTarget {
  remote: OffsiteRemote;
  /** `<BACKUP_S3_PREFIX>docstore/`: the only part of the bucket this copier touches. */
  root: string;
  /** BACKUP_ENC_KEY when set; null only when BACKUP_OFFSITE_ALLOW_PLAINTEXT=true allowed plaintext. */
  key: Buffer | null;
  timeoutMs: number;
}

export type OffsiteConnection = { kind: 'disabled' } | { kind: 'misconfigured' } | { kind: 'enabled'; target: DocstoreOffsiteTarget };

export interface DocstoreOffsiteReport {
  status: 'disabled' | 'misconfigured' | 'busy' | 'failed' | 'done';
  copiedRuns: string[];
  alreadyPresent: number;
  uploadedObjects: number;
  failedRuns: { id: string; error: string }[];
  removedRuns: string[];
  error?: string;
}

interface RemoteObject {
  key: string;
  size: number;
  encrypted: boolean;
  /** The local name this object copies (`<runId>/…`), without the root and the `.enc` suffix. */
  name: string;
}

/**
 * Copies complete document-store backup runs to the off-site bucket that
 * BackupOffsiteService uses for project archives (same BACKUP_S3_* settings,
 * same BACKUP_ENC_KEY encryption policy), under `<prefix>docstore/<runId>/…`.
 *
 * State is the remote listing itself: a remote run with its manifest is a copy,
 * one without is incomplete and gets healed. Data objects go first and the
 * manifest last, as locally. A failed copy never touches the local backup; it
 * raises `docstore_backup_offsite_failed`, which the next complete pass clears.
 */
@Injectable()
export class DocstoreBackupOffsiteService {
  private readonly logger = new Logger(DocstoreBackupOffsiteService.name);
  private syncing = false;
  private connection: OffsiteConnection | null = null;

  /** Replaced in tests. */
  connect: () => OffsiteConnection = () => {
    const setup = loadOffsiteSetup();
    // Misconfiguration is reported (log + root alert) by BackupOffsiteService at start; nothing new here.
    if (setup.kind !== 'enabled') return { kind: setup.kind };
    const c = setup.config;
    return {
      kind: 'enabled',
      target: {
        remote: minioRemote(createOffsiteClient(c), c.bucket),
        root: `${c.prefix}${REMOTE_DOCSTORE_DIR}`,
        key: setup.key,
        timeoutMs: c.timeoutMs,
      },
    };
  };

  constructor(
    private readonly storage: StorageService,
    private readonly alerts: PlatformAlertsService,
  ) {}

  private conn(): OffsiteConnection {
    return (this.connection ??= this.connect());
  }

  isEnabled(): boolean {
    return this.conn().kind === 'enabled';
  }

  /** Ids of complete remote runs; null when off-site copies are not configured. Throws when the bucket cannot be listed. */
  async remoteCompleteRuns(): Promise<Set<string> | null> {
    const conn = this.conn();
    if (conn.kind !== 'enabled') return null;
    const remote = await this.listRemote(conn.target);
    return new Set(summariseRuns(remote.map((o) => o.name)).filter((r) => r.complete).map((r) => r.id));
  }

  /**
   * Copy every complete local run the remote lacks (healing half-copied ones),
   * then apply the local retention rule to the remote runs. Never throws.
   */
  async sync(retentionDays: number, now: Date): Promise<DocstoreOffsiteReport> {
    const report: DocstoreOffsiteReport = {
      status: 'done',
      copiedRuns: [],
      alreadyPresent: 0,
      uploadedObjects: 0,
      failedRuns: [],
      removedRuns: [],
    };
    const conn = this.conn();
    if (conn.kind !== 'enabled') return { ...report, status: conn.kind };
    if (this.syncing) return { ...report, status: 'busy' };
    this.syncing = true;
    const target = conn.target;
    try {
      let local: { name: string; size: number }[];
      let remote: RemoteObject[];
      try {
        local = await this.listLocal();
        remote = await this.listRemote(target);
      } catch (err: any) {
        const error = String(err?.message ?? err).slice(0, 500);
        await this.fail(`the backups could not be listed: ${error}`, { error });
        return { ...report, status: 'failed', error };
      }

      const remoteRuns = new Map(summariseRuns(remote.map((o) => o.name)).map((r) => [r.id, r]));
      const localRuns = summariseRuns(local.map((o) => o.name)).filter((r) => r.complete);

      for (const run of localRuns) {
        if (remoteRuns.get(run.id)?.complete) {
          report.alreadyPresent++;
          continue;
        }
        try {
          report.uploadedObjects += await this.copyRun(target, run.id, local, remote);
          report.copiedRuns.push(run.id);
          remoteRuns.set(run.id, { ...run, complete: true });
        } catch (err: any) {
          const error = String(err?.message ?? err).slice(0, 500);
          this.logger.warn(`Off-site copy of document-store backup ${run.id} failed: ${error}`);
          report.failedRuns.push({ id: run.id, error });
        }
      }

      report.removedRuns = await this.applyRemoteRetention(target, [...remoteRuns.values()], remote, retentionDays, now);

      if (report.failedRuns.length) {
        await this.fail(
          `${report.failedRuns.length} run(s) were not copied: ` +
            report.failedRuns.map((f) => `${f.id} (${f.error})`).join('; '),
          { failedRuns: report.failedRuns.map((f) => f.id), error: report.failedRuns[0].error },
        );
        report.status = 'failed';
      } else {
        await this.alerts.resolve(DOCSTORE_BACKUP_OFFSITE_FAILED);
      }
      if (report.copiedRuns.length || report.removedRuns.length || report.failedRuns.length) {
        this.logger.log(
          `Document-store off-site: copied ${report.copiedRuns.length} run(s) (${report.uploadedObjects} object(s)), ` +
            `${report.alreadyPresent} already present, ${report.failedRuns.length} failed, removed ${report.removedRuns.length}`,
        );
      }
      return report;
    } catch (err: any) {
      const error = String(err?.message ?? err).slice(0, 500);
      this.logger.error(`Document-store off-site copy failed: ${error}`);
      await this.fail(error, { error }).catch(() => undefined);
      return { ...report, status: 'failed', error };
    } finally {
      this.syncing = false;
    }
  }

  // ── Copy ──────────────────────────────────────────────────────────────────

  /** Upload the run's objects the remote lacks, then its manifest. Returns how many objects went up. */
  private async copyRun(
    target: DocstoreOffsiteTarget,
    id: string,
    local: { name: string; size: number }[],
    remote: RemoteObject[],
  ): Promise<number> {
    const manifest = manifestKey(id);
    const data = local.filter((o) => o.name.startsWith(`${id}/`) && o.name !== manifest);
    data.sort((a, b) => a.name.localeCompare(b.name));
    let uploaded = 0;
    for (const o of data) {
      // A half-copied run keeps the objects that already made it (either encryption setting).
      const present = remote.some(
        (r) => r.name === o.name && r.size === (r.encrypted ? encryptedSize(o.size) : o.size),
      );
      if (present) continue;
      await this.uploadOne(target, o.name);
      uploaded++;
    }
    // Always last, and always rewritten: until it is there the remote run is incomplete.
    await this.uploadOne(target, manifest);
    return uploaded + 1;
  }

  /** Stream one local object (encrypting it when a key is set) and check what the remote stored. */
  private async uploadOne(target: DocstoreOffsiteTarget, name: string): Promise<void> {
    const remoteKey = `${target.root}${name}${target.key ? ENCRYPTED_SUFFIX : ''}`;
    if (!remoteKey.startsWith(target.root)) throw new Error(`refusing a key outside ${target.root}`);
    const { stream: source, stat } = await this.storage.getPlatformObject(DOCSTORE_BACKUP_BUCKET, name);
    const plainSize = Number(stat.size);
    const totalSize = target.key ? encryptedSize(plainSize) : plainSize;

    let sent = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        sent += chunk.length;
        cb(null, chunk);
      },
    });
    const piped = new Promise<void>((resolve, reject) => {
      const done = (err?: NodeJS.ErrnoException | null) => (err ? reject(err) : resolve());
      if (target.key) pipelineCb(source, createEncryptStream(target.key), counter, done);
      else pipelineCb(source, counter, done);
    });
    piped.catch(() => undefined);

    const meta: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'x-amz-meta-bf-enc': target.key ? 'aes-256-gcm-v1' : 'none',
      'x-amz-meta-bf-plain-size': String(plainSize),
      'x-amz-meta-bf-kind': 'DOCSTORE_BACKUP',
      'x-amz-meta-bf-source': `${DOCSTORE_BACKUP_BUCKET}/${name}`,
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        source.destroy(new Error(`off-site upload timed out after ${target.timeoutMs} ms`));
        reject(new Error(`upload of ${name} timed out after ${target.timeoutMs} ms`));
      }, target.timeoutMs);
    });
    try {
      await Promise.race([Promise.all([target.remote.put(remoteKey, counter, totalSize, meta), piped]), timeout]);
    } finally {
      clearTimeout(timer);
    }

    if (sent !== totalSize) throw new Error(`${name}: sent ${sent} bytes, expected ${totalSize}`);
    const st = await target.remote.stat(remoteKey);
    if (st.size !== totalSize) {
      throw new Error(`${name}: the remote object holds ${st.size} bytes, ${totalSize} were sent`);
    }
    const recorded = st.metaData['bf-plain-size'] ?? st.metaData['x-amz-meta-bf-plain-size'];
    if (recorded != null && Number(recorded) !== plainSize) {
      throw new Error(`${name}: the remote object records ${recorded} plain bytes, ${plainSize} expected`);
    }
  }

  // ── Retention ─────────────────────────────────────────────────────────────

  /**
   * The local rule on the remote runs. Only keys this copier listed under its
   * root are candidates; a delete that the credentials refuse is logged, not alerted.
   */
  private async applyRemoteRetention(
    target: DocstoreOffsiteTarget,
    runs: RunSummary[],
    remote: RemoteObject[],
    retentionDays: number,
    now: Date,
  ): Promise<string[]> {
    const removed: string[] = [];
    for (const id of selectRunsToDelete(runs, now.getTime(), retentionDays)) {
      const objects = remote.filter((o) => o.name.startsWith(`${id}/`) && o.key.startsWith(target.root));
      // The manifest goes first, so a half-deleted run is never counted as a copy.
      objects.sort((a, b) => (a.name === manifestKey(id) ? -1 : b.name === manifestKey(id) ? 1 : 0));
      try {
        for (const o of objects) await target.remote.remove(o.key);
        removed.push(id);
      } catch (err: any) {
        this.logger.warn(`Off-site retention could not remove document-store backup ${id}: ${err?.message}`);
      }
    }
    return removed;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async listLocal(): Promise<{ name: string; size: number }[]> {
    try {
      return await this.storage.listPlatformObjects(DOCSTORE_BACKUP_BUCKET, '');
    } catch (err: any) {
      if (err?.code === 'NoSuchBucket') return [];
      throw err;
    }
  }

  private async listRemote(target: DocstoreOffsiteTarget): Promise<RemoteObject[]> {
    const listed = await target.remote.list(target.root);
    const out: RemoteObject[] = [];
    for (const o of listed) {
      if (!o.name.startsWith(target.root)) continue;
      const rel = o.name.slice(target.root.length);
      const encrypted = rel.endsWith(ENCRYPTED_SUFFIX);
      out.push({ key: o.name, size: o.size, encrypted, name: encrypted ? rel.slice(0, -ENCRYPTED_SUFFIX.length) : rel });
    }
    return out;
  }

  private async fail(detail: string, metadata: Record<string, unknown>): Promise<void> {
    await this.alerts.raise({
      kind: DOCSTORE_BACKUP_OFFSITE_FAILED,
      severity: 'critical',
      title: 'Document-store backup off-site copy failed',
      detail:
        `The off-site copy of the document-store backups did not complete: ${detail}. ` +
        'The local backups are intact; the copy is retried every hour.',
      metadata,
    });
  }
}
