jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('pg', () => ({ Pool: jest.fn() }));
jest.mock('dockerode', () => jest.fn(() => ({})));

import { Logger } from '@nestjs/common';
import { SupabaseImportService } from './supabase-import.service';
import { KeycloakUnavailableError } from '../../common/auth/keycloak-resilience';

/**
 * The auth-user import while Keycloak is unavailable: it waits for the Retry-After instead of
 * reporting users as skipped, and fails the import if Keycloak stays unavailable.
 */
describe('SupabaseImportService user import and an unavailable Keycloak', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  function harness(importRealmUsers: jest.Mock) {
    const waits: number[] = [];
    const self: any = Object.create(SupabaseImportService.prototype);
    self.keycloak = { importRealmUsers };
    self.logger = new Logger('t');
    self.keycloakWait = async (ms: number) => void waits.push(ms);
    const progress = { auth: { skipped: 0, users: 0 }, warnings: [] as string[] };
    const run = (batch: any[]) => self.importUserBatch('realm-p', batch, progress);
    return { run, waits, progress };
  }

  const users = [
    { username: 'a@x.test', email: 'a@x.test' },
    { username: 'b@x.test', email: 'b@x.test' },
  ];

  it('waits for the Retry-After and imports the batch once Keycloak answers', async () => {
    const importRealmUsers = jest
      .fn()
      .mockRejectedValueOnce(new KeycloakUnavailableError('keycloak-admin', 'circuit_open', 12, 'realm-p'))
      .mockResolvedValueOnce(users.map((u, i) => ({ action: 'ADDED', username: u.username, id: `id${i}` })));
    const { run, waits, progress } = harness(importRealmUsers);

    const out = await run(users);
    expect(out.size).toBe(2);
    expect(waits).toEqual([12_000]);
    expect(progress.auth.skipped).toBe(0);
    expect(progress.warnings).toEqual([]);
  });

  it('fails the import loudly when Keycloak stays unavailable (no user silently skipped)', async () => {
    const importRealmUsers = jest
      .fn()
      .mockRejectedValue(new KeycloakUnavailableError('keycloak-admin', 'timeout', 5, 'realm-p'));
    const { run, waits, progress } = harness(importRealmUsers);

    await expect(run(users)).rejects.toBeInstanceOf(KeycloakUnavailableError);
    expect(waits.length).toBe(5);
    expect(progress.auth.skipped).toBe(0);
    expect(progress.warnings).toEqual([]);
  });

  it('a real answer about one user (409) still falls back to one-by-one with a warning', async () => {
    const importRealmUsers = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('conflict'), { response: { status: 409 } }))
      .mockResolvedValueOnce([{ action: 'ADDED', username: 'a@x.test', id: 'id0' }])
      .mockRejectedValueOnce(Object.assign(new Error('bad'), { response: { status: 400, data: { errorMessage: 'bad user' } } }));
    const { run, progress } = harness(importRealmUsers);

    const out = await run(users);
    expect(out.size).toBe(1);
    expect(progress.auth.skipped).toBe(1);
  });
});
