import { BillingService } from './billing.service';

describe('BillingService.listPlans', () => {
  it('adds the Functions limits and the embeddings entitlement the server enforces', async () => {
    const svc = Object.create(BillingService.prototype) as BillingService;
    (svc as any).prisma = {
      plan: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'free', features: null },
          { name: 'pro', features: null },
        ]),
      },
    };
    const [free, pro] = (await svc.listPlans()) as any[];
    expect(free.functionLimits).toEqual({
      functionsPerProject: 10,
      callsPerMonth: 100_000,
      wallClockSeconds: 30,
      memoryMb: 128,
      concurrency: 2,
      scheduleMinMinutes: 5,
    });
    expect(free.embeddingsWithPlatformKey).toBe(false);
    expect(pro.functionLimits.functionsPerProject).toBe(50);
    expect(pro.embeddingsWithPlatformKey).toBe(true);
  });
});
