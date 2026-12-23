jest.mock('./mongodb/mongodb-migration.service', () => ({ MongoMigrationService: class {} }));
jest.mock('./postgres/postgres-migration.service', () => ({ PostgresMigrationService: class {} }));
jest.mock('./mysql/mysql-migration.service', () => ({ MysqlMigrationService: class {} }));
jest.mock('./couchbase/couchbase-migration.service', () => ({ CouchbaseMigrationService: class {} }));
jest.mock('./mssql/mssql-migration.service', () => ({ MssqlMigrationService: class {} }));
jest.mock('./pocketbase/pocketbase-migration.service', () => ({ PocketbaseMigrationService: class {} }));
jest.mock('./appwrite/appwrite-migration.service', () => ({ AppwriteMigrationService: class {} }));

import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtOrPlatformTokenGuard } from '../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../api-tokens/scopes.guard';
import { MongoMigrationController } from './mongodb/mongodb-migration.controller';
import { MongoMigrationService } from './mongodb/mongodb-migration.service';
import { PostgresMigrationController } from './postgres/postgres-migration.controller';
import { PostgresMigrationService } from './postgres/postgres-migration.service';
import { MysqlMigrationController } from './mysql/mysql-migration.controller';
import { MysqlMigrationService } from './mysql/mysql-migration.service';
import { CouchbaseMigrationController } from './couchbase/couchbase-migration.controller';
import { CouchbaseMigrationService } from './couchbase/couchbase-migration.service';
import { MssqlMigrationController } from './mssql/mssql-migration.controller';
import { MssqlMigrationService } from './mssql/mssql-migration.service';
import { PocketbaseMigrationController } from './pocketbase/pocketbase-migration.controller';
import { PocketbaseMigrationService } from './pocketbase/pocketbase-migration.service';
import { AppwriteMigrationController } from './appwrite/appwrite-migration.controller';
import { AppwriteMigrationService } from './appwrite/appwrite-migration.service';

/**
 * The switch of an optional source is the first guard of its routes: while it is off a route answers 404 to
 * everyone, signed in or not, so nobody learns it exists; while it is on, the sign-in check answers as for any route.
 */

/** Stands in for the sign-in guard: no bearer, no entry (the real one answers 401 the same way). */
class SignInRequired implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (!/^Bearer \S+/.test(String(req.headers?.authorization ?? ''))) throw new UnauthorizedException();
    req.user = { sub: 'u1' };
    return true;
  }
}

describe('optional migration source routes: the switch answers before the sign-in check', () => {
  let app: INestApplication;
  let on = false;
  const mongodb = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const postgres = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const mysql = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const couchbase = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const mssql = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const pocketbase = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };
  const appwrite = { enabled: jest.fn(async () => on), validate: jest.fn(async () => ({ valid: true })), start: jest.fn(async () => ({})) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MongoMigrationController, PostgresMigrationController, MysqlMigrationController, CouchbaseMigrationController, MssqlMigrationController, PocketbaseMigrationController, AppwriteMigrationController],
      providers: [
        { provide: MongoMigrationService, useValue: mongodb },
        { provide: PostgresMigrationService, useValue: postgres },
        { provide: MysqlMigrationService, useValue: mysql },
        { provide: CouchbaseMigrationService, useValue: couchbase },
        { provide: MssqlMigrationService, useValue: mssql },
        { provide: PocketbaseMigrationService, useValue: pocketbase },
        { provide: AppwriteMigrationService, useValue: appwrite },
      ],
    })
      .overrideGuard(JwtOrPlatformTokenGuard)
      .useClass(SignInRequired)
      .overrideGuard(ScopesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(() => app.close());

  const routes = [
    '/api/projects/migrate/mongodb/validate',
    '/api/projects/migrate/mongodb',
    '/api/projects/migrate/postgres/validate',
    '/api/projects/migrate/postgres',
    '/api/projects/migrate/mysql/validate',
    '/api/projects/migrate/mysql',
    '/api/projects/migrate/couchbase/validate',
    '/api/projects/migrate/couchbase',
    '/api/projects/migrate/mssql/validate',
    '/api/projects/migrate/mssql',
    '/api/projects/migrate/pocketbase/validate',
    '/api/projects/migrate/pocketbase',
    '/api/projects/migrate/appwrite/validate',
    '/api/projects/migrate/appwrite',
  ];

  it.each(routes)('POST %s without sign-in: 404 while the source is off', async (route) => {
    on = false;
    const res = await request(app.getHttpServer()).post(route).send({ teamId: 't1' });
    expect(res.status).toBe(404);
    expect(mongodb.validate).not.toHaveBeenCalled();
    expect(postgres.validate).not.toHaveBeenCalled();
    expect(mysql.validate).not.toHaveBeenCalled();
    expect(couchbase.validate).not.toHaveBeenCalled();
    expect(couchbase.start).not.toHaveBeenCalled();
    expect(mssql.validate).not.toHaveBeenCalled();
    expect(mssql.start).not.toHaveBeenCalled();
    expect(pocketbase.validate).not.toHaveBeenCalled();
    expect(pocketbase.start).not.toHaveBeenCalled();
    expect(appwrite.validate).not.toHaveBeenCalled();
    expect(appwrite.start).not.toHaveBeenCalled();
  });

  it.each(routes)('POST %s signed in: still 404 while the source is off', async (route) => {
    on = false;
    const res = await request(app.getHttpServer()).post(route).set('Authorization', 'Bearer x').send({ teamId: 't1' });
    expect(res.status).toBe(404);
  });

  it.each(routes)('POST %s without sign-in: 401 while the source is on', async (route) => {
    on = true;
    const res = await request(app.getHttpServer()).post(route).send({ teamId: 't1' });
    expect(res.status).toBe(401);
  });
});
