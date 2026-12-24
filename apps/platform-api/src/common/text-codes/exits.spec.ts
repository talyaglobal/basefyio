import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { DataImportController } from '../../modules/data-import/data-import.controller';
import { DataImportService } from '../../modules/data-import/data-import.service';
import { verificationErrorCode } from '../../modules/projects/backups/backup-verification.service';
import { ProjectExportService } from '../../modules/projects/project-export.service';
import { ProjectsController } from '../../modules/projects/projects.controller';
import { readJobStatus } from '../../modules/source-migration/job/import-jobs';
import { AppwriteMigrationController } from '../../modules/source-migration/sources/appwrite/appwrite-migration.controller';
import { CouchbaseMigrationController } from '../../modules/source-migration/sources/couchbase/couchbase-migration.controller';
import { FirestoreMigrationController } from '../../modules/source-migration/sources/firestore/firestore-migration.controller';
import { MongoMigrationController } from '../../modules/source-migration/sources/mongodb/mongodb-migration.controller';
import { MssqlMigrationController } from '../../modules/source-migration/sources/mssql/mssql-migration.controller';
import { MysqlMigrationController } from '../../modules/source-migration/sources/mysql/mysql-migration.controller';
import { PocketbaseMigrationController } from '../../modules/source-migration/sources/pocketbase/pocketbase-migration.controller';
import { PostgresMigrationController } from '../../modules/source-migration/sources/postgres/postgres-migration.controller';
import { TextCodesInterceptor } from './text-codes.interceptor';

/** Every answer that carries report lines sends their codes. */
const REALTIME = 'Realtime could not be switched on for todos; switch it on in the Realtime page.';
const REALTIME_CODES = { [REALTIME]: { code: 'REALTIME_NOT_ON', params: { name: 'todos' } } };
const job = (progress: object, returnvalue?: object) => ({
  id: 'j1',
  data: { projectId: 'p1', userId: 'u1' },
  progress,
  returnvalue,
  getState: async () => (returnvalue ? 'completed' : 'active'),
});
const queueOf = (j: object) => ({ getJob: async () => j });

describe('answers that carry report lines', () => {
  it('import and migration jobs', async () => {
    const running = job({ step: 'database', percent: 5, detail: 'Comparing tables...' });
    expect(await readJobStatus(queueOf(running) as never, 'j1', 'u1', async () => true)).toMatchObject({
      progress: { detail: 'Comparing tables...', detailCode: { code: 'PROGRESS_COMPARING_TABLES' } },
    });
    const done = job({ step: 'completed', percent: 100, detail: 'Import complete' }, { warnings: [REALTIME] });
    expect(await readJobStatus(queueOf(done) as never, 'j1', 'u1', async () => true)).toMatchObject({
      result: { warnings: [REALTIME], textCodes: REALTIME_CODES },
    });
  });

  it('Import Data jobs, asked for and streamed', async () => {
    const done = job({ step: 'done', detail: 'Inserted 12 rows' }, { warnings: [], badRowsSample: [{ file: 1, row: 2, reason: 'NULL not allowed' }] });
    const service = Object.assign(Object.create(DataImportService.prototype), { queue: queueOf(done), getAuthorizedJob: async () => done });
    const expected = {
      progress: { detailCode: { code: 'PROGRESS_INSERTED', params: { count: 12 } } },
      result: { textCodes: { 'NULL not allowed': { code: 'CELL_NULL' } } },
    };
    expect(await service.getJobStatus('p1', 'u1', 'j1')).toMatchObject(expected);
    expect(await service.pollJobStatus('p1', 'j1')).toMatchObject(expected);
  });

  it('export jobs', async () => {
    const service = Object.assign(Object.create(ProjectExportService.prototype), {
      projectsService: { findOne: async () => ({}) },
      exportQueue: queueOf(job({ step: 'auth', percent: 40, detail: 'Exporting auth realm and users' })),
    });
    expect(await service.getJobStatus('p1', 'j1', 'u1')).toMatchObject({ progress: { detailCode: { code: 'EXPORT_AUTH' } } });
  });

  it('the import log of a project, also one stored before there were codes', async () => {
    const log = { warnings: [REALTIME], lastSync: { warnings: [REALTIME] } };
    const controller = (project: object) =>
      Object.assign(Object.create(ProjectsController.prototype), { projectsService: { findOne: async () => project } });
    await expect(controller({ id: 'p1', supabaseImportLog: log }).findOne('p1', { sub: 'u1' })).resolves.toEqual({
      id: 'p1',
      supabaseImportLog: { ...log, textCodes: REALTIME_CODES, lastSync: { warnings: [REALTIME], textCodes: REALTIME_CODES } },
    });
    const without = { id: 'p1', supabaseImportLog: null };
    await expect(controller(without).findOne('p1', { sub: 'u1' })).resolves.toBe(without);
  });

  it('the routes of every source, inspected files and restores', () => {
    const uses = (target: object) => (Reflect.getMetadata(INTERCEPTORS_METADATA, target) ?? []).includes(TextCodesInterceptor);
    for (const controller of [
      AppwriteMigrationController,
      CouchbaseMigrationController,
      FirestoreMigrationController,
      MongoMigrationController,
      MssqlMigrationController,
      MysqlMigrationController,
      PocketbaseMigrationController,
      PostgresMigrationController,
      DataImportController.prototype.inspect,
      DataImportController.prototype.inspectStaged,
      ProjectsController.prototype.importExportZip,
      ProjectsController.prototype.validateSupabase,
      ProjectsController.prototype.restoreCloudBackup,
    ]) {
      expect([controller.name, uses(controller)]).toEqual([controller.name, true]);
    }
  });

  it('the reason of a backup check', () => {
    expect(verificationErrorCode('12 table(s) restored, 11 count(s) compared, 1 missing, 2 row-count mismatch(es), 3 psql error(s)')).toEqual({
      code: 'DRILL_RESULT',
      params: { restored: 12, counts: 'yes', compared: 11, missing: 1, mismatched: 2, errors: 3 },
    });
    expect(verificationErrorCode('0 table(s) restored, no dump-time counts in this archive')).toEqual({
      code: 'DRILL_RESULT',
      params: { restored: 0, counts: 'no', compared: 0, missing: 0, mismatched: 0, errors: 0 },
    });
    expect(verificationErrorCode('no auto-backup exists for this project yet')).toEqual({ code: 'DRILL_NO_BACKUP' });
    expect(verificationErrorCode('ENOSPC: no space left on device')).toBeNull();
    expect(verificationErrorCode(null)).toBeNull();
  });
});
