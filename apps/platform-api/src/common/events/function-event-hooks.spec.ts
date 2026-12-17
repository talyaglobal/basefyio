import { AuthUserEvent, emitAuthUserEvent, emitStorageObjectEvent, onAuthUserEvent, onStorageObjectEvent, StorageObjectEvent, subjectOf } from './function-event-hooks';
import { KeycloakAdminService } from '../../modules/auth/keycloak-admin.service';
import { StorageCatalogService } from '../../modules/storage/storage-catalog.service';

/** Stage 16: auth and storage changes reach Functions triggers through the process-wide hooks, after success only. */
describe('function event hooks', () => {
  it('a throwing listener never reaches the emitter; unsubscribe stops delivery', () => {
    const seen: AuthUserEvent[] = [];
    const off1 = onAuthUserEvent(() => {
      throw new Error('boom');
    });
    const off2 = onAuthUserEvent((e) => seen.push(e));
    expect(() => emitAuthUserEvent({ realm: 'r', userId: 'u', event: 'user.created' })).not.toThrow();
    emitAuthUserEvent({ realm: '', userId: 'u', event: 'user.created' });
    off1();
    off2();
    emitAuthUserEvent({ realm: 'r', userId: 'u2', event: 'user.created' });
    expect(seen).toEqual([{ realm: 'r', userId: 'u', event: 'user.created' }]);
  });

  it('subjectOf reads sub from a token without trusting anything else', () => {
    const tok = (p: unknown) => `x.${Buffer.from(JSON.stringify(p)).toString('base64url')}.y`;
    expect(subjectOf(tok({ sub: 'abc' }))).toBe('abc');
    expect(subjectOf(tok({ sub: 5 }))).toBeNull();
    expect(subjectOf('nope')).toBeNull();
    expect(subjectOf(undefined)).toBeNull();
  });

  it('KeycloakAdminService announces created and deleted users, never a failed change', async () => {
    const svc = new KeycloakAdminService({ get: () => undefined } as any);
    const users = {
      create: jest.fn().mockResolvedValue({ id: 'new-id' }),
      del: jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('kc down')),
    };
    (svc as any).client = { users };
    jest.spyOn(svc as any, 'ensureAuth').mockResolvedValue(undefined);
    jest.spyOn(svc as any, 'ensureEditUsername').mockResolvedValue(undefined);
    jest.spyOn(svc as any, 'ensureUnmanagedAttributes').mockResolvedValue(undefined);
    const seen: AuthUserEvent[] = [];
    const off = onAuthUserEvent((e) => seen.push(e));
    try {
      await svc.createProjectUser('realm-a', { email: 'a@x.io' }, false);
      await svc.deleteUser('realm-a', 'u1');
      await expect(svc.deleteUser('realm-a', 'u2')).rejects.toThrow();
    } finally {
      off();
    }
    expect(seen).toEqual([
      { realm: 'realm-a', userId: 'new-id', event: 'user.created' },
      { realm: 'realm-a', userId: 'u1', event: 'user.deleted' },
    ]);
  });

  it('StorageCatalogService announces uploads and deletes even when the catalog is off; folder markers are not objects', async () => {
    const runner = { supabaseCompatEnabled: jest.fn(async () => false), runAsOwner: jest.fn() };
    const catalog = new StorageCatalogService(runner as any);
    const seen: StorageObjectEvent[] = [];
    const off = onStorageObjectEvent((e) => seen.push(e));
    try {
      await catalog.recordUpload('proj-a', 'avatars', 'me.png', { size: 3, metaData: { 'content-type': 'image/png' } }, 'application/octet-stream', undefined);
      await catalog.recordUpload('proj-a', 'avatars', 'folder/', { size: 0 }, 'x', undefined);
      await catalog.deleteObjects('proj-a', 'avatars', ['me.png', 'dir/']);
    } finally {
      off();
    }
    expect(runner.runAsOwner).not.toHaveBeenCalled();
    expect(seen).toEqual([
      { projectId: 'proj-a', bucket: 'avatars', name: 'me.png', event: 'object.created', size: 3, contentType: 'image/png' },
      { projectId: 'proj-a', bucket: 'avatars', name: 'me.png', event: 'object.deleted' },
    ]);
  });

  it('a sign-in token announces user.signed_in for its subject (sign-in paths call this next to the MAU count)', () => {
    const { ProjectSdkAuthService } = require('../../modules/projects/project-sdk-auth.service');
    const svc = Object.create(ProjectSdkAuthService.prototype);
    const seen: AuthUserEvent[] = [];
    const off = onAuthUserEvent((e) => seen.push(e));
    try {
      svc.signedIn('realm-a', `h.${Buffer.from(JSON.stringify({ sub: 'u9' })).toString('base64url')}.s`);
      svc.signedIn('realm-a', 'garbage');
      svc.signedIn(null, `h.${Buffer.from(JSON.stringify({ sub: 'u9' })).toString('base64url')}.s`);
    } finally {
      off();
    }
    expect(seen).toEqual([{ realm: 'realm-a', userId: 'u9', event: 'user.signed_in' }]);
  });

  it('nothing is built or sent while no one listens', () => {
    expect(() => emitStorageObjectEvent({ projectId: 'p', bucket: 'b', name: 'n', event: 'object.created' })).not.toThrow();
  });
});
