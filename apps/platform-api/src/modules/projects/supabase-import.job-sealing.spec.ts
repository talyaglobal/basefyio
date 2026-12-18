// field-crypto reads the key lazily on first use; set it before anything runs.
process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { SupabaseImportService } from './supabase-import.service';
import { decryptRequired, isEncrypted } from '../../common/crypto/field-crypto';

/**
 * SEC-49: the import job waits in the queue for up to hours. The source's credentials were
 * already sealed there; the new project's own database password is sealed the same way, so
 * nothing in the queue reads in clear.
 */
describe('Supabase import job data', () => {
  it('seals the project database password next to the source credentials', async () => {
    const svc: any = Object.create(SupabaseImportService.prototype);
    svc.logger = { log: jest.fn(), warn: jest.fn() };
    svc.assertPublicSourceUrl = jest.fn(async () => undefined);
    svc.validateConnection = jest.fn(async () => undefined);
    svc.ensureImportQueueRunning = jest.fn(async () => undefined);
    svc.projectsService = {
      getProjectForSupabaseImport: jest.fn(async () => ({
        id: 'p1', name: 'P', slug: 'p', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'owner',
        dbPassword: 'project-db-pass', dbName: 'd', keycloakRealm: 'r',
      })),
    };
    svc.importQueue = { add: jest.fn(async () => ({ id: '9' })) };

    await svc.importProject('https://src.example', 'service-key', 'P', 't1', 'u1', 'source-db-pass', 'p1', 'sync');

    const data = svc.importQueue.add.mock.calls[0][1];
    const raw = JSON.stringify(data);
    for (const secret of ['project-db-pass', 'service-key', 'source-db-pass']) expect(raw).not.toContain(secret);
    expect(isEncrypted(data.dbPassword)).toBe(true);
    expect(decryptRequired(data.dbPassword)).toBe('project-db-pass');
  });
});
