import { coded, type CodedError } from '../../../common/errors/coded';
/**
 * What the barman archive of the whole server can recover to.
 *
 * CNPG writes one folder per base backup, `<server>/base/<backupId>/`, with a
 * `backup.info` key=value file next to the data. A restore can target any
 * instant after the END of a base backup (the copy is only consistent from
 * there) up to the newest archived WAL segment, which Postgres reports in
 * `pg_stat_archiver.last_archived_time` on the live server.
 */

export interface BaseBackupInfo {
  backupId: string;
  status: string;
  beginTime: Date | null;
  endTime: Date | null;
}

export interface ArchiverStatus {
  lastArchivedAt: Date | null;
  lastFailedAt: Date | null;
  failedCount: number;
  archivedCount: number;
}

export interface ClusterWindow {
  earliest: string | null;
  latest: string | null;
  continuousFrom: string | null;
  baseBackupCount: number;
  walSegmentCount: number;
  retentionDays: number;
  archivingHealthy: boolean;
}

/** A segment is closed at least every archive_timeout (300 s on the cluster); quiet longer than this is a stall. */
export const ARCHIVE_STALE_MS = 15 * 60_000;

/** barman writes `2026-11-28 02:03:44.123456+00:00`; JS wants `T` and at most milliseconds. */
export function parseBarmanTime(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const v = raw.trim();
  if (!v || v === 'None') return null;
  const iso = v
    .replace(' ', 'T')
    .replace(/(\.\d{3})\d+/, '$1')
    .replace(/([+-]\d{2})$/, '$1:00');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t) : null;
}

export function parseBackupInfo(backupId: string, text: string): BaseBackupInfo {
  const fields: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return {
    backupId,
    status: (fields.status || '').toUpperCase(),
    beginTime: parseBarmanTime(fields.begin_time),
    endTime: parseBarmanTime(fields.end_time),
  };
}

/** Backup ids found under `<server>/base/` in a bucket listing. */
export function backupIdsFromKeys(keys: string[], server: string): string[] {
  const prefix = `${server}/base/`;
  const ids = new Set<string>();
  for (const k of keys) {
    if (!k.startsWith(prefix)) continue;
    const id = k.slice(prefix.length).split('/')[0];
    if (/^\d{8}T\d{6}$/.test(id)) ids.add(id);
  }
  return [...ids].sort();
}

/** Completed bases, oldest first. */
export function usableBases(infos: BaseBackupInfo[]): (BaseBackupInfo & { endTime: Date })[] {
  return infos
    .filter((b): b is BaseBackupInfo & { endTime: Date } => b.status === 'DONE' && b.endTime instanceof Date)
    .sort((a, b) => a.endTime.getTime() - b.endTime.getTime());
}

/** The newest completed base that ended before `target`, or null. */
export function chooseBaseBackup(infos: BaseBackupInfo[], target: Date): BaseBackupInfo | null {
  const before = usableBases(infos).filter((b) => b.endTime.getTime() < target.getTime());
  return before.length ? before[before.length - 1] : null;
}

export function archivingHealthy(a: ArchiverStatus | null, now: Date): boolean {
  if (!a?.lastArchivedAt) return false;
  if (now.getTime() - a.lastArchivedAt.getTime() > ARCHIVE_STALE_MS) return false;
  if (a.lastFailedAt && a.lastFailedAt.getTime() > a.lastArchivedAt.getTime()) return false;
  return true;
}

export function computeClusterWindow(input: {
  bases: BaseBackupInfo[];
  archiver: ArchiverStatus | null;
  now: Date;
  retentionDays: number;
}): ClusterWindow {
  const bases = usableBases(input.bases);
  const healthy = archivingHealthy(input.archiver, input.now);
  const base = {
    baseBackupCount: bases.length,
    walSegmentCount: input.archiver?.archivedCount ?? 0,
    retentionDays: input.retentionDays,
    archivingHealthy: healthy,
  };
  if (!bases.length) return { earliest: null, latest: null, continuousFrom: null, ...base };

  const earliest = bases[0].endTime;
  const newestBaseEnd = bases[bases.length - 1].endTime;
  let latest = input.archiver?.lastArchivedAt ?? newestBaseEnd;
  if (latest.getTime() > input.now.getTime()) latest = input.now;
  if (latest.getTime() < newestBaseEnd.getTime()) latest = newestBaseEnd;
  return {
    earliest: earliest.toISOString(),
    latest: latest.toISOString(),
    // Every instant in the window is replayed exactly; there is no snapshot fallback here.
    continuousFrom: earliest.toISOString(),
    ...base,
  };
}

/** Why a target cannot be restored, or null when it can. */
export function targetOutsideWindow(window: ClusterWindow, target: Date): CodedError | null {
  if (!window.earliest || !window.latest) {
    return coded('PITR_NO_PLATFORM_BACKUP', 'The platform has no completed base backup yet, so there is nothing to recover from.');
  }
  if (target.getTime() <= new Date(window.earliest).getTime()) {
    return coded('PITR_TARGET_TOO_EARLY', `That time is before the earliest recoverable moment (${window.earliest}).`, { earliest: window.earliest });
  }
  if (target.getTime() > new Date(window.latest).getTime()) {
    return coded('PITR_TARGET_TOO_LATE', `That time is after the latest archived change (${window.latest}). Try again in a few minutes or pick an earlier time.`, { latest: window.latest });
  }
  return null;
}
