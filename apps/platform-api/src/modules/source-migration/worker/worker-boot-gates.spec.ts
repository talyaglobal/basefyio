import { PrismaService } from '../../../prisma/prisma.service';
import { KeycloakAdminService } from '../../auth/keycloak-admin.service';
import { PgBouncerService } from '../../pgbouncer/pgbouncer.service';
import { InfrastructureService } from '../../infrastructure/infrastructure.service';
import { DataEngineService } from '../../data-engine/data-engine.service';
import { StorageService } from '../../storage/storage.service';
import { VectorStoreService } from '../../embedding/vector-store.service';
import { ProjectsService } from '../../projects/projects.service';
import { DashboardFanoutService } from '../../../common/realtime/dashboard-fanout.service';
import { RealtimeStreamService } from '../../../common/realtime/realtime-stream.service';

/**
 * The api boot work of every provider the worker shares with the api: skipped with MIGRATION_WORKER=only, run as
 * before when the switch is unset or `off` (api pods keep all of it).
 */
const ORIGINAL = process.env.MIGRATION_WORKER;
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.MIGRATION_WORKER;
  else process.env.MIGRATION_WORKER = ORIGINAL;
});

const quiet = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

/** Each case returns the spy that stands for the api boot work, after running the hook. */
const CASES: Array<[string, () => Promise<jest.Mock>]> = [
  [
    'PrismaService: credential backfill',
    async () => {
      const svc: any = Object.create(PrismaService.prototype);
      const backfill = jest.fn(async () => 0);
      for (const [k, v] of Object.entries({
        logger: quiet(),
        installCredentialCrypto: jest.fn(),
        $use: jest.fn(),
        $connect: jest.fn(async () => undefined),
        backfillProjectCredentials: backfill,
      })) Object.defineProperty(svc, k, { value: v, writable: true });
      await svc.onModuleInit();
      expect(svc.$connect).toHaveBeenCalled(); // the connection itself is always made
      return backfill;
    },
  ],
  [
    'KeycloakAdminService: platform start-up steps',
    async () => {
      const svc: any = Object.create(KeycloakAdminService.prototype);
      svc.config = { get: () => 'http://keycloak:8080' };
      const steps = jest.fn(async () => undefined);
      svc.bootstrapInBackground = steps;
      await svc.onModuleInit();
      await svc.whenReady();
      expect(svc.client).toBeDefined(); // the admin client exists either way; it signs in on first use
      return steps;
    },
  ],
  [
    'PgBouncerService: config writer and reconcile loop',
    async () => {
      const svc: any = Object.create(PgBouncerService.prototype);
      svc.logger = quiet();
      const regenerate = jest.fn(async () => undefined);
      svc.regenerateConfig = regenerate;
      svc.startReconcile = jest.fn();
      await svc.onModuleInit();
      expect(svc.startReconcile.mock.calls.length).toBe(regenerate.mock.calls.length);
      return regenerate;
    },
  ],
  [
    'InfrastructureService: Docker connect and reconcile',
    async () => {
      const svc: any = Object.create(InfrastructureService.prototype);
      svc.config = { get: () => undefined };
      svc.logger = quiet();
      svc.createClient = jest.fn(() => ({}));
      const connect = jest.fn(async () => undefined);
      svc.connect = connect;
      await svc.onModuleInit();
      return connect;
    },
  ],
  [
    'DataEngineService: engine start',
    async () => {
      const svc: any = Object.create(DataEngineService.prototype);
      const init = jest.fn(async () => undefined);
      svc.tryInit = init;
      await svc.onModuleInit();
      return init;
    },
  ],
  [
    'StorageService: listing closure, store probe, usage pass',
    async () => {
      const svc: any = Object.create(StorageService.prototype);
      svc.logger = quiet();
      svc.caps = { describe: () => 'minio', driver: 'minio' };
      const closure = jest.fn();
      svc.scheduleListingClosure = closure;
      svc.prisma = { project: { count: jest.fn(async () => 0) } };
      await svc.onModuleInit();
      return closure;
    },
  ],
  [
    'VectorStoreService: store DDL',
    async () => {
      const svc: any = Object.create(VectorStoreService.prototype);
      const ensure = jest.fn(async () => undefined);
      svc.ensureStore = ensure;
      await svc.onModuleInit();
      return ensure;
    },
  ],
  [
    'ProjectsService: read-only role repair',
    async () => {
      const svc: any = Object.create(ProjectsService.prototype);
      const repair = jest.fn(async () => 0);
      svc.repairMissingReadonlyRoles = repair;
      svc.onApplicationBootstrap();
      return repair;
    },
  ],
  [
    'DashboardFanoutService: subscriber (publishing stays on)',
    async () => {
      const svc: any = Object.create(DashboardFanoutService.prototype);
      svc.enabled = true;
      const subscribe = jest.fn();
      svc.ensureSubscriber = subscribe;
      const setFanout = jest.spyOn(RealtimeStreamService, 'setFanout').mockImplementation(() => undefined);
      svc.onModuleInit();
      expect(setFanout).toHaveBeenCalledWith(svc);
      setFanout.mockRestore();
      return subscribe;
    },
  ],
];

describe.each([
  ['unset', undefined, true],
  ['off', 'off', true],
  ['only', 'only', false],
])('MIGRATION_WORKER %s', (_label, value, runs) => {
  beforeEach(() => {
    if (value === undefined) delete process.env.MIGRATION_WORKER;
    else process.env.MIGRATION_WORKER = value;
  });

  it.each(CASES)(`%s ${runs ? 'runs' : 'is skipped'}`, async (_name, run) => {
    const work = await run();
    if (runs) expect(work).toHaveBeenCalled();
    else expect(work).not.toHaveBeenCalled();
  });
});
