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
