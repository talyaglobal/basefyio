/**
 * HTTP-level check that the API-key cache changes no decision the guards make:
 * unknown keys and projects that stay closed are still refused, a deactivation made
 * on this replica takes effect on the next request, one made elsewhere within
 * the 5 s bound, and a data request costs one project query, not two.
 */
import { Controller, Get, INestApplication, Param, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { DB_LOAD_CONFIG, readDbLoadConfig } from '../db/db-load.config';
import { QuotaExceededException } from '../../modules/billing/quota.service';
import { PROJECT_WAKE_DEPS, ProjectWakeService } from '../project-wake/project-wake.service';
import { ApiKeyCacheService } from './api-key-cache.service';
import { ApiKeyGuard } from './api-key.guard';
import { DataApiGuard } from './data-api.guard';

@Controller('api/rest/v1')
@UseGuards(ApiKeyGuard, DataApiGuard)
class DataController {
  @Get(':table')
  list(@Param('table') table: string) {
    return { table };
  }
}

type Row = {
  id: string;
  anonKey: string;
  serviceKey: string;
  serviceKeyLastUsedAt: Date | null;
  keycloakRealm: string;
  status: string;
  deactivatedAt: Date | null;
  dataApiEnabled: boolean;
  restExposedSchemas: string[];
};

describe('API key cache behind the guards (HTTP)', () => {
  let app: INestApplication;
  let clock: number;
  let row: Row;
  let middlewares: Array<(params: any, next: (p: any) => Promise<any>) => Promise<any>>;
  let prisma: any;

  /** A Prisma write as the app makes it: through the registered middlewares. */
  const prismaWrite = (params: any, apply: () => void) => {
    const run = (i: number, p: any): Promise<any> =>
      i < middlewares.length ? middlewares[i](p, (np) => run(i + 1, np)) : Promise.resolve(apply());
    return run(0, params);
  };

  beforeEach(async () => {
    clock = 1_000_000;
    middlewares = [];
    row = {
      id: 'p1',
      anonKey: 'anon-1',
      serviceKey: 'svc-1',
      serviceKeyLastUsedAt: new Date(),
      keycloakRealm: 'r1',
      status: 'ACTIVE',
      deactivatedAt: null,
      dataApiEnabled: true,
      restExposedSchemas: ['public'],
    };
    prisma = {
      $use: (fn: any) => middlewares.push(fn),
      project: {
        findFirst: jest.fn(async ({ where }: any) => {
          const key = where.OR[0].anonKey;
          return key === row.anonKey || key === row.serviceKey ? { ...row } : null;
        }),
        findUnique: jest.fn(async () => ({ ...row, teamId: 't1', team: { accountStatus: 'ACTIVE' } })),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      projectSecretKey: { findUnique: jest.fn().mockResolvedValue(null), update: jest.fn() },
    };
    // The organization's plan is full, so a deactivated project stays closed.
    const full = { hasScheduledDowngrade: async () => false, assertCanCreateProject: jest.fn().mockRejectedValue(new QuotaExceededException('full', 'projects')), takePlanSlot: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      controllers: [DataController],
      providers: [
        ApiKeyGuard,
        DataApiGuard,
        ApiKeyCacheService,
        ProjectWakeService,
        { provide: PROJECT_WAKE_DEPS, useValue: { quota: full } },
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: DB_LOAD_CONFIG, useValue: readDbLoadConfig({}) },
        { provide: 'API_KEY_CACHE_NOW', useValue: () => clock },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const get = (key?: string) => {
    const r = request(app.getHttpServer()).get('/api/rest/v1/todos');
    return key ? r.set('apikey', key) : r;
  };

  it('refuses an unknown key, and refuses it again from the negative cache', async () => {
    await get('nope').expect(401);
    await get('nope').expect(401);
    expect(prisma.project.findFirst).toHaveBeenCalledTimes(1);
    await get().expect(401);
  });

  it('serves a known key with one project query for both guards', async () => {
    await get('anon-1').expect(200, { table: 'todos' });
    await get('anon-1').expect(200);
    await get('anon-1').expect(200);
    expect(prisma.project.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.project.findUnique).not.toHaveBeenCalled();
  });

  it('sees a project deactivated on this replica on the very next request (423)', async () => {
    await get('anon-1').expect(200);
    await prismaWrite(
      { model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { status: 'PAUSED', deactivatedAt: new Date() } } },
      () => {
        row.status = 'PAUSED';
        row.deactivatedAt = new Date();
      },
    );
    const res = await get('anon-1').expect(423);
    expect(res.body.code).toBe('project_deactivated');
    expect(res.body.details).toEqual({ reason: 'plan_limit' });
  });

  it('sees a project deactivated on another replica within 5 s (TTL bound)', async () => {
    await get('anon-1').expect(200);
    // Changed in the database by another replica: no local invalidation, no broadcast.
    row.status = 'PAUSED';
    row.deactivatedAt = new Date();
    clock += 4_000;
    await get('anon-1').expect(200); // still within the bound
    clock += 1_001;
    await get('anon-1').expect(423);
  });

  it('refuses a deleted project and a rotated key', async () => {
    await get('anon-1').expect(200);
    await prismaWrite({ model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { anonKey: 'anon-2' } } }, () => {
      row.anonKey = 'anon-2';
    });
    await get('anon-1').expect(401);
    await get('anon-2').expect(200);

    await prismaWrite({ model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { status: 'DELETED' } } }, () => {
      row.status = 'DELETED';
    });
    await get('anon-2').expect(401);
  });

  it('honours the Data API switch from the same row (403)', async () => {
    await get('anon-1').expect(200);
    await prismaWrite({ model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { dataApiEnabled: false } } }, () => {
      row.dataApiEnabled = false;
    });
    await get('anon-1').expect(403);
    expect(prisma.project.findUnique).not.toHaveBeenCalled();
  });

  it('still refuses the service key in the query string when it is cached', async () => {
    await get('svc-1').expect(200);
    await request(app.getHttpServer()).get('/api/rest/v1/todos?apikey=svc-1').expect(401);
  });
});
