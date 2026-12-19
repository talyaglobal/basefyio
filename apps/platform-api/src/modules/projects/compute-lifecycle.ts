import { execFile } from 'child_process';
import { createReadStream, createWriteStream } from 'fs';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { platformPgChildEnv } from '../../common/pg/pg-ssl';
import { clusterNameFor, isComputeClusterHost } from '../infrastructure/compute/cnpg-cluster';
import { buildExportDumpArgs } from './backups/archive-restore-sql';
import { ENCRYPTED_SUFFIX, createEncryptStream, getBackupKey } from './backups/backup-crypto';
import { dumpFailureReason } from './backups/dump-login';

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
  uploadPlatformFileFromPath(bucket: string, key: string, path: string, contentType?: string): Promise<{ size: number }>;
  statObjectIn(bucket: string, key: string): Promise<{ size: number } | null>;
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

type ExecFile = (file: string, args: string[], opts: { env: NodeJS.ProcessEnv; maxBuffer: number }) => Promise<unknown>;

/**
 * pg_dump of the project database with the instance's admin login, encrypted with
 * BACKUP_ENC_KEY when one is set, uploaded and read back: the object must exist with the size
 * that was written, or this throws and the purge stops (the project stays in the trash).
 */
export async function takeFinalDump(
  storage: FinalDumpStorage,
  input: FinalDumpInput,
  run: ExecFile = promisify(execFile) as unknown as ExecFile,
  now: Date = new Date(),
): Promise<FinalDump> {
  const dir = await mkdtemp(join(tmpdir(), 'bf-final-dump-'));
  try {
    const sqlPath = join(dir, 'dump.sql');
    const env = { ...process.env, PGPASSWORD: input.login.password, PGCONNECT_TIMEOUT: '10', ...platformPgChildEnv(input.login.host) };
    try {
      await run('pg_dump', buildExportDumpArgs(input.login, input.dbName, sqlPath), { env, maxBuffer: 1024 * 1024 * 16 });
    } catch (err: any) {
      throw new Error(`final dump of ${input.dbName} failed: ${dumpFailureReason(err, [input.login.password, ...(input.secrets ?? [])])}`);
    }
    const written = await stat(sqlPath).catch(() => null);
    if (!written || written.size === 0) throw new Error(`final dump of ${input.dbName} is empty`);

    const key = getBackupKey();
    let uploadPath = sqlPath;
    if (key) {
      uploadPath = `${sqlPath}${ENCRYPTED_SUFFIX}`;
      await pipeline(createReadStream(sqlPath), createEncryptStream(key), createWriteStream(uploadPath));
    }
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const objectKey = `${input.teamId || 'no-team'}/${input.projectId}/${stamp}-${input.dbName}.sql${key ? ENCRYPTED_SUFFIX : ''}`;
    const uploaded = await storage.uploadPlatformFileFromPath(FINAL_DUMP_BUCKET, objectKey, uploadPath);
    const stored = await storage.statObjectIn(FINAL_DUMP_BUCKET, objectKey);
    if (!stored || Number(stored.size) !== uploaded.size || uploaded.size === 0) {
      throw new Error(`final dump of ${input.dbName} could not be read back from ${FINAL_DUMP_BUCKET}/${objectKey}`);
    }
    return { bucket: FINAL_DUMP_BUCKET, key: objectKey, size: uploaded.size, encrypted: !!key };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
