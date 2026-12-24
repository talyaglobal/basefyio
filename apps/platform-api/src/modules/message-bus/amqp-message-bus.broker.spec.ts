import { AmqpMessageBus } from './amqp-message-bus.service';

/** Against a real RabbitMQ (CI service): BUS_TEST_URL=amqp://127.0.0.1:5672. Skipped without it. */
const url = process.env.BUS_TEST_URL;

function memoryRedis() {
  const m = new Map<string, string>();
  return {
    set: async (k: string, v: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx && m.has(k)) return null;
      m.set(k, v);
      return 'OK';
    },
    get: async (k: string) => m.get(k) ?? null,
    expire: async () => 1,
    del: async (k: string) => Number(m.delete(k)),
  };
}

const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok()) return;
  throw new Error('timed out');
};

(url ? describe : describe.skip)('AmqpMessageBus on a real broker', () => {
  const metrics = { increment: jest.fn(), setGauge: jest.fn(), observeRequest: jest.fn() };
  const durable = memoryRedis();
  const bus = new AmqpMessageBus({ get: () => url } as any, { getDurableClient: () => durable } as any, metrics as any);

  beforeAll(async () => {
    await bus.onModuleInit();
    await until(() => bus.isConnected(), 20_000);
  }, 30_000);
  afterAll(() => bus.onModuleDestroy());

  it('a failed job returns to its own queue after the delay', async () => {
    const attempts: number[] = [];
    await bus.consumeJob('jobs.usage', async (m) => {
      attempts.push(m.attempt);
      if (m.attempt === 1) throw new Error('first try fails');
    });
    const id = await bus.publishJob('jobs.usage', {});
    await until(() => attempts.length === 2, 25_000);
    expect(attempts).toEqual([1, 2]);
    await until(() => metrics.increment.mock.calls.some(([k]) => k === 'bus_consumed_jobs.usage'), 5_000);
    expect(await durable.get(`bus:done:${id}`)).toBe('done');
  }, 40_000);

  it('keeps consuming after the broker closed the channel', async () => {
    const seen: string[] = [];
    await bus.consumeJob('jobs.webhooks', async (m) => void seen.push(m.id));
    const channels = (bus as any).consumerChannels as any[];
    const broken = channels[channels.length - 1];
    broken.ack({ fields: { deliveryTag: 4_242 } }); // unknown tag: PRECONDITION_FAILED, the channel closes
    await until(() => !channels.includes(broken), 5_000);
    const id = await bus.publishJob('jobs.webhooks', {});
    await until(() => seen.includes(id), 10_000);
    expect(bus.isConnected()).toBe(true);
  }, 30_000);
});
