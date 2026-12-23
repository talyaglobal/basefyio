import { Readable, Transform, pipeline } from 'stream';
import { platformPgChildEnv } from '../../common/pg/pg-ssl';
import { clusterNameFor, isComputeClusterHost } from '../infrastructure/compute/cnpg-cluster';
import { ENCRYPTED_SUFFIX, createEncryptStream, getBackupKey } from './backups/backup-crypto';
import { dumpFailureReason } from './backups/dump-login';
import { RunOptions, runPgTool } from './pitr-cluster/pg-stream';

/**
 * Trash, restore and purge of a project whose database lives on a reserved compute instance
 * (`db_host` = `p-<12 hex>-rw.<ns>.svc`). Every other project never reaches this file: the
 * check is on the row itself, so with no such project nothing changes.
 */

/** The CNPG cluster of a project on a reserved instance, or null for every other project. */
export function computeClusterOf(project: { id: string; dbHost?: string | null }): string | null {
  if (!isComputeClusterHost(project.dbHost)) return null;
  const fromHost = String(project.dbHost).split('-rw.')[0];
  // The host names the cluster, and the cluster name derives from the project id: both must agree.
  if (fromHost !== clusterNameFor(project.id)) {
    throw new Error(`project ${project.id}: database host ${project.dbHost} is not this project's compute instance`);
  }
  return fromHost;
}

/** Final dumps before a purge; kept until an operator removes them (no lifecycle rule). */
export const FINAL_DUMP_BUCKET = 'bf-platform-final-dumps';

export interface FinalDumpStorage {
  ensurePlatformBucket(bucket: string): Promise<void>;
  putPlatformObjectStream(bucket: string, key: string, stream: Readable): Promise<void>;
  statObjectIn(bucket: string, key: string): Promise<{ size: number } | null>;
  removePlatformObject(bucket: string, key: string): Promise<void>;
}

/** A pg_dump that runs longer than this is killed and the purge fails (it is retried later). */
const DEFAULT_FINAL_DUMP_TIMEOUT_MS = 2 * 60 * 60 * 1000;

function finalDumpTimeoutMs(): number {
  const n = Number(process.env.COMPUTE_FINAL_DUMP_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FINAL_DUMP_TIMEOUT_MS;
}

export interface FinalDumpInput {
  projectId: string;
  teamId?: string | null;
  dbName: string;
  login: { host: string; port: number; user: string; password: string };
  /** Secrets kept out of any error text. */
  secrets?: string[];
}

export interface FinalDump {
  bucket: string;
  key: string;
  size: number;
  encrypted: boolean;
}

type PgTool = (cmd: string, args: string[], o: RunOptions) => Promise<{ stdout: string; stderr: string }>;

/**
 * pg_dump of the project database (custom format, pg_restore can load it) with the instance's
 * admin login, streamed through the BACKUP_ENC_KEY encryptor when one is set straight into object
 * storage: nothing is written to the pod's disk (its writable paths are small emptyDirs, and a
 * dump can be gigabytes). The bytes are counted on the way; the stored object must be read back
 * with exactly that size, or this throws and the purge stops (the project stays in the trash).
 * pg_dump is killed after COMPUTE_FINAL_DUMP_TIMEOUT_MS (default 2 h). A killed or failed pg_dump
 * still ends its stdout normally, so on any failure the object just written is removed (best
 * effort, logged): only verified dumps stay in the bucket.
 */
export async function takeFinalDump(
  storage: FinalDumpStorage,
  input: FinalDumpInput,
  run: PgTool = runPgTool,
  now: Date = new Date(),
  log: (msg: string) => void = () => undefined,
): Promise<FinalDump> {
  const key = getBackupKey();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const objectKey = `${input.teamId || 'no-team'}/${input.projectId}/${stamp}-${input.dbName}.dump${key ? ENCRYPTED_SUFFIX : ''}`;
  const args = [
    '--host', input.login.host,
    '--port', String(input.login.port),
    '--username', input.login.user,
    '--dbname', input.dbName,
    '--format=custom',
    // Owners and privileges are kept: a recovery may want them; pg_restore can drop them.
    '--no-subscriptions',
    '--no-publications',
    '--no-password',
  ];
  const env = { ...process.env, PGPASSWORD: input.login.password, PGCONNECT_TIMEOUT: '10', ...platformPgChildEnv(input.login.host) };

  await storage.ensurePlatformBucket(FINAL_DUMP_BUCKET);
  let bytes = 0;
  const discard = async () => {
    try {
      await storage.removePlatformObject(FINAL_DUMP_BUCKET, objectKey);
    } catch (err: any) {
      log(`could not remove the unverified final dump ${FINAL_DUMP_BUCKET}/${objectKey}: ${err?.message ?? err}`);
    }
  };
  try {
    await run('pg_dump', args, {
      env,
      timeoutMs: finalDumpTimeoutMs(),
      sink: async (stdout) => {
        const counter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            bytes += chunk.length;
            cb(null, chunk);
          },
        });
        const stages: Array<NodeJS.ReadWriteStream> = key ? [createEncryptStream(key), counter] : [counter];
        const body = pipeline(stdout, ...(stages as [NodeJS.ReadWriteStream]), (err) => {
          if (err) (body as Readable).destroy(err);
        }) as unknown as Readable;
        await storage.putPlatformObjectStream(FINAL_DUMP_BUCKET, objectKey, body);
      },
    });
  } catch (err: any) {
    await discard();
    throw new Error(`final dump of ${input.dbName} failed: ${dumpFailureReason(err, [input.login.password, ...(input.secrets ?? [])])}`);
  }
  if (bytes === 0) {
    await discard();
    throw new Error(`final dump of ${input.dbName} is empty`);
  }
  let stored: { size: number } | null;
  try {
    stored = await storage.statObjectIn(FINAL_DUMP_BUCKET, objectKey);
  } catch (err) {
    await discard();
    throw err;
  }
  if (!stored || Number(stored.size) !== bytes) {
    await discard();
    throw new Error(`final dump of ${input.dbName} could not be read back from ${FINAL_DUMP_BUCKET}/${objectKey}`);
  }
  return { bucket: FINAL_DUMP_BUCKET, key: objectKey, size: bytes, encrypted: !!key };
}
