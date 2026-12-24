import { Injectable, Logger, OnModuleInit, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/** The subset of commands durable state needs; bound to the durable client. */
export interface DurableCommands {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  incr(key: string): Promise<number>;
  incrby(key: string, value: number): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  keys(pattern: string): Promise<string[]>;
  /** Every key matching the pattern, walked with SCAN (never blocks the server like KEYS). */
  scan(pattern: string): Promise<string[]>;
  getdel(key: string): Promise<string | null>;
  hincrby(key: string, field: string, value: number): Promise<number>;
  /** The whole hash, removed in the same step; empty when there is none. */
  takeHash(key: string): Promise<Record<string, string>>;
  /** Many hashes in one round trip, in the order of the keys. */
  hashes(keys: string[]): Promise<Record<string, string>[]>;
  /** Sets the key whether or not it exists, and says in the same step whether it is new. */
  claim(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  /** Deletes the key only while it holds this value. */
  release(key: string, value: string): Promise<void>;
}

export const CLAIM_KEY = `
local had = redis.call('EXISTS', KEYS[1])
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return had
`;
export const RELEASE_KEY = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

/**
 * Count a hit and give the window its end in one step. As two commands, a stop between INCR and
 * EXPIRE left a counter that never ends: a client locked out until someone noticed. A counter
 * found without an end gets one, so one left behind by that repairs itself on the next hit.
 */
export const COUNT_HIT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 or redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis;
  /**
   * Durable state — BullMQ bookkeeping, the cron-leader lease, usage counters
   * — goes to a second instance configured `noeviction` (`REDIS_QUEUE_URL`).
   * The cache instance runs `allkeys-lru`, which under memory pressure could
   * evict exactly the keys whose loss is not harmless. With one Redis
   * configured both names point at the same connection, as before.
   */
  private durableClient!: Redis;

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    this.connect();
  }

  /**
   * Also called by the getters: a queue worker can report ready, and ask for a lock, before Nest has run
   * this module's init hook.
   */
  private connect(): void {
    if (this.client) return;
    const url = this.config.get<string>('redis.url') || 'redis://localhost:6379';
    this.client = new Redis(url);
    const queueUrl = this.config.get<string>('redis.queueUrl') || url;
    this.durableClient = queueUrl === url ? this.client : new Redis(queueUrl);
    this.logger.log(
      queueUrl === url
        ? 'Redis client connected (one instance for cache and durable state)'
        : 'Redis clients connected (cache and a separate durable instance)',
    );
  }

  /**
   * Closed last, after every other module's onModuleDestroy: services that hand off on shutdown (the
   * database-log decoder clearing its live key and lease, the cron leader releasing its lease) still need
   * Redis then. With the close in onModuleDestroy Nest could run it first, so those writes were dropped and
   * a rolling deploy held the realtime source and the lease on a dead pod until their TTLs ran out.
   */
  onApplicationShutdown() {
    this.client.disconnect();
    if (this.durableClient !== this.client) this.durableClient.disconnect();
  }

  /** The connection for state that must not be evicted. */
  getDurableClient(): Redis {
    this.connect();
    return this.durableClient;
  }

  /** The same small command surface as this service, on the durable connection. */
  durable(): DurableCommands {
    const c = () => this.durableClient;
    return {
      get: (key) => c().get(key),
      set: async (key, value, ttlSeconds) => {
        await c().set(key, value, 'EX', ttlSeconds);
      },
      del: async (key) => {
        await c().del(key);
      },
      incr: (key) => c().incr(key),
      incrby: (key, value) => c().incrby(key, value),
      expire: async (key, seconds) => {
        await c().expire(key, seconds);
      },
      mget: (...keys) => c().mget(...keys),
      keys: (pattern) => c().keys(pattern),
      scan: async (pattern) => {
        const found = new Set<string>();
        let cursor = '0';
        do {
          const [next, batch] = await c().scan(cursor, 'MATCH', pattern, 'COUNT', 500);
          cursor = next;
          for (const k of batch) found.add(k);
        } while (cursor !== '0');
        return [...found];
      },
      getdel: (key) => RedisService.getdelOn(c(), key),
      hincrby: (key, field, value) => c().hincrby(key, field, value),
      takeHash: async (key) => {
        const res = await c().multi().hgetall(key).del(key).exec();
        const [err, hash] = res?.[0] ?? [new Error('the transaction was aborted'), null];
        if (err) throw err;
        return (hash ?? {}) as Record<string, string>;
      },
      hashes: async (keys) => {
        if (keys.length === 0) return [];
        const pipe = c().pipeline();
        for (const key of keys) pipe.hgetall(key);
        const res = (await pipe.exec()) ?? [];
        return keys.map((_, i) => {
          const [err, hash] = res[i] ?? [new Error('no answer'), null];
          if (err) throw err;
          return (hash ?? {}) as Record<string, string>;
        });
      },
      claim: async (key, value, ttlSeconds) => Number(await c().eval(CLAIM_KEY, 1, key, value, String(ttlSeconds))) === 0,
      release: async (key, value) => {
        await c().eval(RELEASE_KEY, 1, key, value);
      },
    };
  }

  private static async getdelOn(client: Redis, key: string): Promise<string | null> {
    // GETDEL is atomic on Redis 6.2+; the script is the same thing for older servers.
    try {
      return await (client as any).getdel(key);
    } catch {
      const script = `
        local val = redis.call('GET', KEYS[1])
        if val then redis.call('DEL', KEYS[1]) end
        return val
      `;
      return (await client.eval(script, 1, key)) as string | null;
    }
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  /**
   * Cross-replica mutex on the durable (noeviction) instance. Returns true when
   * the lock was taken; `releaseLock` frees it only if `token` still owns it.
   */
  async tryLock(key: string, token: string, ttlSeconds: number): Promise<boolean> {
    const res = await this.durableClient.set(key, token, 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.durableClient.eval(RELEASE_KEY, 1, key, token);
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async incr(key: string): Promise<number> {
    return this.client.incr(key);
  }

  /** Counts one hit in a window that starts with the first one; the count so far. */
  async hit(key: string, windowSeconds: number): Promise<number> {
    return Number(await this.client.eval(COUNT_HIT, 1, key, String(windowSeconds)));
  }

  async incrby(key: string, value: number): Promise<number> {
    return this.client.incrby(key, value);
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return this.client.mget(...keys);
  }

  async keys(pattern: string): Promise<string[]> {
    return this.client.keys(pattern);
  }

  async expire(key: string, seconds: number): Promise<void> {
    await this.client.expire(key, seconds);
  }

  async getdel(key: string): Promise<string | null> {
    // Use GETDEL for atomic get-and-delete (Redis 6.2+)
    // Falls back to Lua script if GETDEL is not available
    try {
      const val = await (this.client as any).getdel(key);
      return val;
    } catch {
      const script = `
        local val = redis.call('GET', KEYS[1])
        if val then redis.call('DEL', KEYS[1]) end
        return val
      `;
      const val = await this.client.eval(script, 1, key);
      return val as string | null;
    }
  }

  getClient(): Redis {
    this.connect();
    return this.client;
  }

  /** True once the shared client has a live connection. */
  isReady(): boolean {
    return this.client?.status === 'ready';
  }

  /** Publish on a pub/sub channel; resolves to the number of receivers. */
  async publish(channel: string, message: string): Promise<number> {
    return this.client.publish(channel, message);
  }

  /**
   * A dedicated connection for SUBSCRIBE. A connection in subscriber mode can
   * run no other command, so it must never be the shared client.
   */
  createSubscriber(): Redis {
    if (!this.client) throw new Error('Redis client is not initialised yet');
    return this.client.duplicate();
  }
}
