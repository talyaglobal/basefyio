import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SupabaseImportService } from './supabase-import.service';
import { firestoreCancelKey, firestoreTeamLockKey, RELEASE_IF_OWNER } from '../source-migration/sources/firestore/firestore-run-keys';
import { JobCancelFlags, importCancelKey } from '../source-migration/job/cancel-flags';

/**
 * Cancel on the shared import queue. A Firestore job may run on another replica, so its cancel also sets a Redis
 * flag the worker polls, and a job removed before it ran gives its team lock back. Every import job (Supabase too)
 * also gets the shared cancel flag in the durable Redis, read by the processor on whichever pod runs it.
 */
function build(name: string, data: Record<string, unknown>, opts: { canManage?: boolean } = {}) {
  const svc: any = Object.create(SupabaseImportService.prototype);
  svc.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  svc.cancelFlags = new JobCancelFlags(() => svc.redis?.getDurableClient(), svc.logger);
  const job = { id: '42', name, data, getState: jest.fn(async () => 'waiting'), remove: jest.fn(async () => undefined) };
  svc.importQueue = { getJob: jest.fn(async () => job) };
  svc.projectsService = { findOne: jest.fn(async () => ({ canManage: opts.canManage ?? true })), forceDelete: jest.fn(async () => undefined) };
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
  svc.redis = { getClient: () => client, getDurableClient: () => client };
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

  it('flags a Supabase import in Redis too (the job may run in the migration worker), with no Firestore keys', async () => {
    const b = build('supabase-import', { projectId: 'p1', preserveProjectOnCancel: false });
    await b.svc.cancelImport('42', 'u1');
    expect(b.client.set).toHaveBeenCalledTimes(1);
    expect(b.client.set).toHaveBeenCalledWith(importCancelKey('42'), '1', 'EX', expect.any(Number));
    expect(b.store.has(firestoreCancelKey('42'))).toBe(false);
    expect(b.client.eval).not.toHaveBeenCalled();
    expect(b.svc.isJobCancelled('42')).toBe(true);
    expect(b.projects.forceDelete).toHaveBeenCalledWith('p1');
  });

  describe('who may cancel, and when (N4)', () => {
    it('a team member who did not start the import and may not delete the project is refused; nothing is touched', async () => {
      const b = build('postgres-import', { projectId: 'p1', userId: 'starter', preserveProjectOnCancel: false }, { canManage: false });
      await expect(b.svc.cancelImport('42', 'member')).rejects.toBeInstanceOf(ForbiddenException);
      expect(b.projects.forceDelete).not.toHaveBeenCalled();
      expect(b.job.remove).not.toHaveBeenCalled();
      expect(b.client.set).not.toHaveBeenCalled();
    });

    it('the member who started the import may cancel it while it waits', async () => {
      const b = build('postgres-import', { projectId: 'p1', userId: 'starter', preserveProjectOnCancel: false }, { canManage: false });
      await expect(b.svc.cancelImport('42', 'starter')).resolves.toEqual({ message: 'Import cancelled' });
      expect(b.projects.forceDelete).toHaveBeenCalledWith('p1');
    });

    it.each(['completed', 'failed'])('a %s import cannot be cancelled and its project is never deleted', async (state) => {
      const b = build('postgres-import', { projectId: 'p1', userId: 'u1', preserveProjectOnCancel: false });
      b.job.getState.mockResolvedValue(state);
      await expect(b.svc.cancelImport('42', 'u1')).rejects.toBeInstanceOf(ConflictException);
      expect(b.projects.forceDelete).not.toHaveBeenCalled();
      expect(b.client.set).not.toHaveBeenCalled();
    });

    it('a run that completes during the grace period keeps its project', async () => {
      const b = build('postgres-import', { projectId: 'p1', userId: 'u1', preserveProjectOnCancel: false });
      b.job.getState.mockResolvedValueOnce('active').mockResolvedValueOnce('active').mockResolvedValue('completed');
      (b.job as any).moveToFailed = jest.fn(async () => {
        throw new Error('Missing lock');
      });
      const res = await b.svc.cancelImport('42', 'u1');
      expect(res.message).toMatch(/finished before/);
      expect(b.projects.forceDelete).not.toHaveBeenCalled();
    }, 10_000);
  });
});
