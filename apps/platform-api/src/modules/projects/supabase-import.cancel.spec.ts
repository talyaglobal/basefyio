import { SupabaseImportService } from './supabase-import.service';
import { firestoreCancelKey, firestoreTeamLockKey, RELEASE_IF_OWNER } from '../source-migration/sources/firestore/firestore-run-keys';

/**
 * Cancel on the shared import queue. A Firestore job may run on another replica, so its cancel also sets a Redis
 * flag the worker polls, and a job removed before it ran gives its team lock back. A Supabase import keeps the
 * in-memory flag only, as before.
 */
function build(name: string, data: Record<string, unknown>) {
  const svc: any = Object.create(SupabaseImportService.prototype);
  svc.cancelledJobs = new Set<string>();
  svc.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const job = { id: '42', name, data, getState: jest.fn(async () => 'waiting'), remove: jest.fn(async () => undefined) };
  svc.importQueue = { getJob: jest.fn(async () => job) };
  svc.projectsService = { findOne: jest.fn(async () => ({})), forceDelete: jest.fn(async () => undefined) };
  const store = new Map<string, string>();
  const client = {
    set: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
      return 'OK';
    }),
    eval: jest.fn(async (script: string, _n: number, key: string, token: string) => {
      if (script === RELEASE_IF_OWNER && store.get(key)?.startsWith(token)) store.delete(key);
      return 1;
    }),
  };
  svc.redis = { getClient: () => client };
  return { svc: svc as SupabaseImportService, store, client, job, projects: svc.projectsService };
}

describe('SupabaseImportService.cancelImport', () => {
  it('flags a Firestore job in Redis for any replica, frees its team lock and deletes the new project', async () => {
    const b = build('firestore-import', { projectId: 'p1', teamId: 't1', lockToken: 'tok', preserveProjectOnCancel: false });
    b.store.set(firestoreTeamLockKey('t1'), 'tok:42');
    await b.svc.cancelImport('42', 'u1');
    expect(b.store.get(firestoreCancelKey('42'))).toBe('1');
    expect(b.client.set).toHaveBeenCalledWith(firestoreCancelKey('42'), '1', 'EX', expect.any(Number));
    expect(b.store.has(firestoreTeamLockKey('t1'))).toBe(false);
    expect(b.svc.isJobCancelled('42')).toBe(true);
    expect(b.projects.forceDelete).toHaveBeenCalledWith('p1');
  });

  it('keeps the team lock of a Firestore job that was running: it may still be stopping, and frees the lock itself', async () => {
    const b = build('firestore-import', { projectId: 'p1', teamId: 't1', lockToken: 'tok', preserveProjectOnCancel: true });
    b.store.set(firestoreTeamLockKey('t1'), 'tok:42');
    b.job.getState.mockResolvedValue('active');
    (b.job as any).moveToFailed = jest.fn(async () => undefined);
    await b.svc.cancelImport('42', 'u1');
    expect((b.job as any).moveToFailed).toHaveBeenCalled();
    expect(b.store.get(firestoreTeamLockKey('t1'))).toBe('tok:42');
    expect(b.store.get(firestoreCancelKey('42'))).toBe('1');
  }, 10_000);

  it('frees the lock of an auto-cancelled Firestore job only when the job never ran', async () => {
    const b = build('firestore-import', {});
    (b.svc as any).activity = { append: jest.fn(async () => undefined) };
    const notify = (job: unknown) => (b.svc as any).notifyAutoCancelledJob(job, 'stale');
    b.store.set(firestoreTeamLockKey('t1'), 'tok:42');
    await notify({ id: '42', name: 'firestore-import', processedOn: Date.now() - 60_000, data: { projectId: 'p1', teamId: 't1', lockToken: 'tok' } });
    expect(b.store.get(firestoreTeamLockKey('t1'))).toBe('tok:42');
    await notify({ id: '42', name: 'firestore-import', data: { projectId: 'p1', teamId: 't1', lockToken: 'tok' } });
    expect(b.store.has(firestoreTeamLockKey('t1'))).toBe(false);
  });

  it('leaves a Supabase import as it was: in-memory flag only, no Redis keys', async () => {
    const b = build('supabase-import', { projectId: 'p1', preserveProjectOnCancel: false });
    await b.svc.cancelImport('42', 'u1');
    expect(b.client.set).not.toHaveBeenCalled();
    expect(b.client.eval).not.toHaveBeenCalled();
    expect(b.svc.isJobCancelled('42')).toBe(true);
    expect(b.projects.forceDelete).toHaveBeenCalledWith('p1');
  });
});
