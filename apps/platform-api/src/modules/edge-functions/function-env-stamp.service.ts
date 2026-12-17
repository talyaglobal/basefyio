import { Injectable, Optional } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/**
 * A per-project stamp of what a function's environment is built from (secrets, egress list). Every write bumps it in
 * the durable Redis, so every API replica sees on its next call that its cached copy is stale (E3/E9: a secret set or
 * removed is visible on the very next call, not after the gateway's cache lifetime). The replica that made the change
 * also notes it locally, so it never depends on Redis for its own writes.
 *
 * `read` answers null when Redis is absent or failing: the gateway then keeps its copy for at most one second.
 */
@Injectable()
export class FunctionEnvStampService {
  private readonly local = new Map<string, number>();

  constructor(@Optional() private readonly redis?: RedisService) {}

  private key(projectId: string): string {
    return `fn:envstamp:${projectId}`;
  }

  async bump(projectId: string): Promise<void> {
    this.local.set(projectId, Date.now());
    if (this.local.size > 5000) {
      const cutoff = Date.now() - 60_000;
      for (const [k, t] of this.local) if (t < cutoff) this.local.delete(k);
    }
    if (!this.redis) return;
    try {
      const d = this.redis.durable();
      const k = this.key(projectId);
      await d.incr(k);
      await d.expire(k, 30 * 86_400);
    } catch {
      /* the other replicas fall back to their one-second bound */
    }
  }

  /** The shared stamp, or null when it cannot be read (no Redis, or Redis failing). */
  async read(projectId: string): Promise<string | null> {
    if (!this.redis) return null;
    try {
      return (await this.redis.durable().get(this.key(projectId))) ?? '0';
    } catch {
      return null;
    }
  }

  /** Whether this replica changed the project's environment at or after `at` (ms). */
  changedSince(projectId: string, at: number): boolean {
    const t = this.local.get(projectId);
    return t !== undefined && t >= at;
  }
}
