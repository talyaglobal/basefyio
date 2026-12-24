const disconnect = jest.fn();
jest.mock('ioredis', () => jest.fn().mockImplementation(() => ({ disconnect, on: jest.fn() })));
import { RedisService } from './redis.service';

/**
 * Redis is closed last on shutdown (onApplicationShutdown), never in onModuleDestroy, where Nest may run it
 * before the services that still hand off through it (database-log decoder live key and lease).
 */
describe('RedisService shutdown order', () => {
  it('keeps the connection through onModuleDestroy and closes it on application shutdown', () => {
    const svc = new RedisService({ get: () => undefined } as any);
    svc.onModuleInit();
    expect((svc as any).onModuleDestroy).toBeUndefined();
    svc.onApplicationShutdown();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

it('connects on first use when a queue worker asks before the init hook, and only once', () => {
  const Redis = jest.requireMock('ioredis') as jest.Mock;
  Redis.mockClear();
  const svc = new RedisService({ get: () => undefined } as any);
  const early = svc.getDurableClient();
  expect(early).toBeDefined();
  svc.onModuleInit();
  expect(svc.getClient()).toBe(early);
  expect(Redis).toHaveBeenCalledTimes(1);
});
