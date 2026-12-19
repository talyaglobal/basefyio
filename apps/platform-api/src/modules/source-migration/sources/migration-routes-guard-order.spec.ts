jest.mock('./mongodb/mongodb-migration.service', () => ({ MongoMigrationService: class {} }));
jest.mock('./postgres/postgres-migration.service', () => ({ PostgresMigrationService: class {} }));

import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtOrPlatformTokenGuard } from '../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../api-tokens/scopes.guard';
import { MongoMigrationController } from './mongodb/mongodb-migration.controller';
import { MongoMigrationService } from './mongodb/mongodb-migration.service';
import { PostgresMigrationController } from './postgres/postgres-migration.controller';
import { PostgresMigrationService } from './postgres/postgres-migration.service';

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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MongoMigrationController, PostgresMigrationController],
      providers: [
        { provide: MongoMigrationService, useValue: mongodb },
        { provide: PostgresMigrationService, useValue: postgres },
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

  const routes = ['/api/projects/migrate/mongodb/validate', '/api/projects/migrate/mongodb', '/api/projects/migrate/postgres/validate', '/api/projects/migrate/postgres'];

  it.each(routes)('POST %s without sign-in: 404 while the source is off', async (route) => {
    on = false;
    const res = await request(app.getHttpServer()).post(route).send({ teamId: 't1' });
    expect(res.status).toBe(404);
    expect(mongodb.validate).not.toHaveBeenCalled();
    expect(postgres.validate).not.toHaveBeenCalled();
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
