import { Test } from '@nestjs/testing';
import { processBootMode } from '../../../boot-mode';
import { PrismaService } from '../../../prisma/prisma.service';
import { ComputeWorkerHealthController } from './compute-worker-health.controller';
import { ComputeWorkerAppModule } from './compute-worker-app.module';
import { ComputeWorkerModule } from './compute-worker.module';
import { ComputeWorkerService } from './compute-worker.service';

function res() {
  const r: any = { code: 0, body: null };
  r.status = (c: number) => ((r.code = c), r);
  r.json = (b: unknown) => ((r.body = b), r);
  return r;
}

describe('COMPUTE_WORKER boot mode', () => {
  it('only COMPUTE_WORKER=only starts the worker process', () => {
    expect(processBootMode({})).toBe('api');
    expect(processBootMode({ COMPUTE_WORKER: 'inline', DEDICATED_DB_DRIVER: 'kubernetes' })).toBe('api');
    expect(processBootMode({ COMPUTE_WORKER: 'only' })).toBe('compute-worker');
    expect(processBootMode({ COMPUTE_WORKER: ' ONLY ' })).toBe('compute-worker');
  });

  it('the worker app loads configuration, the platform database and the worker; one controller, health', () => {
    const imports: any[] = Reflect.getMetadata('imports', ComputeWorkerAppModule);
    expect(imports).toHaveLength(3);
    expect(imports).toContain(ComputeWorkerModule);
    expect(Reflect.getMetadata('controllers', ComputeWorkerAppModule)).toEqual([ComputeWorkerHealthController]);
    expect(Reflect.getMetadata('path', ComputeWorkerHealthController)).toBe('health');
  });

  it('health: degraded and not ready without a Kubernetes client', async () => {
    const worker = { driver: null, workerId: 'w' } as unknown as ComputeWorkerService;
    const prisma: any = { $queryRawUnsafe: jest.fn(async () => [1]) };
    const c = new ComputeWorkerHealthController(prisma, worker);
    expect(c.health()).toMatchObject({ status: 'degraded', mode: 'compute-worker' });
    const r = res();
    await c.ready(r);
    expect(r).toMatchObject({ code: 503, body: { ready: false, reason: 'kubernetes' } });
  });

  it('health: ready with a client and the database, not ready without the database', async () => {
    const worker = { driver: {}, workerId: 'w' } as unknown as ComputeWorkerService;
    const prisma: any = { $queryRawUnsafe: jest.fn(async () => [1]) };
    const c = new ComputeWorkerHealthController(prisma, worker);
    expect(c.health()).toMatchObject({ status: 'ok' });
    const ok = res();
    await c.ready(ok);
    expect(ok).toMatchObject({ code: 200, body: { ready: true } });
    prisma.$queryRawUnsafe.mockRejectedValueOnce(new Error('down'));
    const down = res();
    await c.ready(down);
    expect(down).toMatchObject({ code: 503, body: { reason: 'database' } });
  });

  it('the worker module resolves; outside a pod it holds no client and claims nothing', async () => {
    const prevHost = process.env.KUBERNETES_SERVICE_HOST;
    delete process.env.KUBERNETES_SERVICE_HOST;
    const prisma: any = { computeJob: { findMany: jest.fn(async () => []) }, $transaction: jest.fn() };
    const mod = await Test.createTestingModule({ imports: [ComputeWorkerModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    const app = mod.createNestApplication({ logger: false });
    await app.init();
    const worker = app.get(ComputeWorkerService);
    expect(worker.driver).toBeNull();
    await worker.pump();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await app.close();
    if (prevHost !== undefined) process.env.KUBERNETES_SERVICE_HOST = prevHost;
  });
});
