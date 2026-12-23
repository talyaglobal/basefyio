/** Running exports remembered in this browser, so that a page reload keeps following them. */

const STORAGE_KEY = 'basefyio_active_exports';
/** The running import, kept by lib/import-progress-context.tsx. */
export const ACTIVE_IMPORT_KEY = 'basefyio_active_import';

/** The server keeps a manual export and its job for 24 hours. */
export const EXPORT_KEPT_MS = 24 * 60 * 60 * 1000;

export interface SavedExport {
  jobId: string;
  projectId: string;
  projectName: string;
  startedAt: number;
}

function read(): SavedExport[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is SavedExport =>
        !!x &&
        typeof x.jobId === 'string' &&
        typeof x.projectId === 'string' &&
        typeof x.projectName === 'string' &&
        typeof x.startedAt === 'number',
    );
  } catch {
    return [];
  }
}

function write(items: SavedExport[]): void {
  try {
    if (items.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

/** Exports still worth following, newest first; older ones are forgotten. */
export function readSavedExports(now = Date.now()): SavedExport[] {
  const all = read();
  const fresh = all.filter((x) => now - x.startedAt < EXPORT_KEPT_MS);
  if (fresh.length !== all.length) write(fresh);
  return fresh;
}

// One entry is added or removed at a time, on what is stored right now: another tab may be
// following an export of its own.
export function saveExport(item: SavedExport): void {
  write([item, ...read().filter((x) => x.jobId !== item.jobId)]);
}

/** On sign-out: the next person in this browser does not see the project names of the last one. */
export function forgetSavedJobs(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(ACTIVE_IMPORT_KEY);
  } catch {}
}

export function forgetExport(jobId: string): void {
  write(read().filter((x) => x.jobId !== jobId));
}
