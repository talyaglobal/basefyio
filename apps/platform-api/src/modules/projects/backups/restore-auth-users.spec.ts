import { archivedUser, authUserRestoreWarnings, restoreArchivedUsers } from './restore-auth-users';
import { KeycloakUnavailableError } from '../../../common/auth/keycloak-resilience';
import type { ImportedRealmUser } from '../../auth/keycloak-admin.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const conflict = () => Object.assign(new Error('Network response was not OK.'), { response: { status: 409 } });

/** A realm as the identity service behaves: ids are unique everywhere, a batch goes in whole or not at all. */
function realm(opts: { takenElsewhere?: string[]; present?: Array<{ id: string; email: string }>; breaks?: string[] } = {}) {
  const users = new Map<string, ImportedRealmUser>();
  const present = new Map((opts.present ?? []).map((p) => [p.email, p.id]));
  const importUsers = jest.fn(async (batch: ImportedRealmUser[]) => {
    for (const u of batch) {
      if (opts.breaks?.includes(u.email)) throw Object.assign(new Error('bad'), { response: { status: 500 } });
      if (!present.has(u.email) && opts.takenElsewhere?.includes(u.id)) throw conflict();
    }
    return batch.map((u) => {
      const there = present.get(u.email);
      if (there) return { action: 'SKIPPED' as const, username: u.username, id: there };
      users.set(u.email, u);
      return { action: 'ADDED' as const, username: u.username, id: u.id };
    });
  });
  return { users, importUsers };
}

describe('users of a backup', () => {
  it('come back as they were: id, blocked, unconfirmed, phone, metadata, creation time', async () => {
    const r = realm();
    const out = await restoreArchivedUsers(
      [
        {
          id: id(1), email: 'A@x.io', username: 'a@x.io', firstName: 'Ada', lastName: 'L', enabled: false, emailVerified: false,
          phoneNumber: '+905551112233', phoneVerified: true, createdTimestamp: 1600000000000,
          app_metadata: { role: 'editor' }, user_metadata: { city: 'Izmir' },
        },
        { id: id(2), email: 'b@x.io', enabled: true, emailVerified: true },
      ],
      r,
    );
    expect(out).toMatchObject({ restored: 2, newIds: 0, disabled: 1, existing: [], failed: [] });
    const a = r.users.get('A@x.io')!;
    expect(a).toMatchObject({ id: id(1), enabled: false, emailVerified: false, firstName: 'Ada', createdTimestamp: 1600000000000 });
    expect(a.attributes).toEqual({
      app_metadata: ['{"role":"editor"}'], user_metadata: ['{"city":"Izmir"}'], phoneNumber: ['+905551112233'], phoneVerified: ['true'],
    });
    expect(r.users.get('b@x.io')).toMatchObject({ id: id(2), enabled: true, emailVerified: true, firstName: 'b', lastName: 'b' });
  });

  it('a ban with an end keeps it, one that is over by now is lifted, one without an end stays', async () => {
    const r = realm();
    const banEndsAt = jest.fn().mockResolvedValue(undefined);
    const end = new Date(Date.now() + 3_600_000).toISOString();
    const out = await restoreArchivedUsers(
      [
        { id: id(1), email: 'timed@x.io', enabled: false, bannedUntil: end },
        { id: id(2), email: 'over@x.io', enabled: false, bannedUntil: '2020-01-01T00:00:00.000Z' },
        { id: id(3), email: 'forever@x.io', enabled: false },
        { id: id(4), email: 'odd@x.io', enabled: false, bannedUntil: { a: 1 } },
      ],
      { ...r, banEndsAt },
    );
    expect(out).toMatchObject({ restored: 4, disabled: 3 });
    expect(r.users.get('timed@x.io')).toMatchObject({ enabled: false, attributes: { banned_until: [end] } });
    expect(r.users.get('over@x.io')!.enabled).toBe(true);
    expect(r.users.get('forever@x.io')!.enabled).toBe(false);
    expect(r.users.get('odd@x.io')!.enabled).toBe(false);
    expect(banEndsAt.mock.calls).toEqual([[id(1), Date.parse(end)]]);
  });

  it('keep the anonymous mark, so they are not taken for ordinary accounts', () => {
    expect(archivedUser({ id: id(1), email: 'n@anonymous.invalid', isAnonymous: true })!.user.attributes!.is_anonymous).toEqual(['true']);
  });

  it('get a new id only when theirs is taken by another project, and the others keep theirs', async () => {
    const r = realm({ takenElsewhere: [id(2)] });
    const out = await restoreArchivedUsers([1, 2, 3].map((n) => ({ id: id(n), email: `u${n}@x.io` })), r);
    expect(out).toMatchObject({ restored: 3, newIds: 1, failed: [] });
    expect(r.users.get('u1@x.io')!.id).toBe(id(1));
    expect(r.users.get('u2@x.io')!.id).not.toBe(id(2));
    expect(r.users.get('u3@x.io')!.id).toBe(id(3));
    expect(authUserRestoreWarnings(out).join(' ')).toMatch(/1 auth user\(s\) received a new id/);
  });

  it('are left alone when they exist, and a different id there is said', async () => {
    const r = realm({ present: [{ email: 'same@x.io', id: id(1) }, { email: 'other@x.io', id: id(9) }] });
    const out = await restoreArchivedUsers([{ id: id(1), email: 'same@x.io' }, { id: id(2), email: 'other@x.io' }], r);
    expect(out).toMatchObject({ restored: 0, otherIds: 1 });
    expect(out.existing).toHaveLength(2);
    expect(authUserRestoreWarnings(out)).toHaveLength(2);
  });

  it('do not lose the rest of the batch to one the service refuses', async () => {
    const r = realm({ breaks: ['bad@x.io'] });
    const out = await restoreArchivedUsers([{ id: id(1), email: 'ok@x.io' }, { id: id(2), email: 'bad@x.io' }], r);
    expect(out).toMatchObject({ restored: 1, failed: ['bad@x.io'] });
  });

  it('go in batches of a hundred', async () => {
    const r = realm();
    await restoreArchivedUsers(Array.from({ length: 250 }, (_, n) => ({ id: id(n), email: `u${n}@x.io` })), r);
    expect(r.importUsers.mock.calls.map((c) => c[0].length)).toEqual([100, 100, 50]);
  });

  it('are counted, not asked for again and again, when the sign-in service stays away', async () => {
    const importUsers = jest.fn(async () => {
      throw Object.assign(Object.create(KeycloakUnavailableError.prototype), { retryAfterSeconds: 1 });
    });
    const out = await restoreArchivedUsers(
      Array.from({ length: 250 }, (_, n) => ({ id: id(n), email: `u${n}@x.io` })),
      { importUsers, wait: async () => undefined },
    );
    expect(out.failed).toHaveLength(250);
    expect(importUsers).toHaveBeenCalledTimes(3);
  });

  it('never trust the uploaded file: wrong types, a bad id and entries without an address', async () => {
    const r = realm();
    const out = await restoreArchivedUsers(
      [null, 'x', { username: 'nomail' }, { id: '../../x', email: 'c@x.io', enabled: 'no', emailVerified: 'yes', app_metadata: 'admin', createdTimestamp: 'soon', firstName: { a: 1 } }],
      r,
    );
    expect(out).toMatchObject({ restored: 1, newIds: 1 });
    expect(out.failed).toHaveLength(3);
    const c = r.users.get('c@x.io')!;
    expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(c).toMatchObject({ emailVerified: false, firstName: 'c' });
    expect(c).not.toHaveProperty('createdTimestamp');
    expect(c.attributes!.app_metadata).toEqual(['{"provider":"email","providers":["email"]}']);
  });

  it('say nothing when there is nothing to say', () => {
    expect(authUserRestoreWarnings({ restored: 3, newIds: 0, disabled: 0, existing: [], otherIds: 0, failed: [] })).toEqual([]);
  });
});
