import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RedisService } from '../redis/redis.service';

/** Deploys a project may start per hour (R11.3). A build costs a sandbox, CPU and registry traffic. */
export const DEPLOYS_PER_PROJECT_PER_HOUR = 60;
/** How long a deploy slot is held at most if its holder dies before releasing it. */
export const DEPLOY_SLOT_TTL_MS = 5 * 60_000;

export const DEPLOY_IN_PROGRESS_CODE = 'DEPLOY_IN_PROGRESS';
export const DEPLOY_RATE_LIMITED_CODE = 'DEPLOY_RATE_LIMITED';

const RELEASE_IF_OWNER = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

/**
 * One deploy per project at a time, and a per-project hourly budget (R11.3). Unpacking and building an
 * upload is the most expensive thing a caller can ask of the control plane; without this a token could
 * keep every replica busy inflating archives.
 *
 * The slot is a Redis key set with NX (shared by every replica) plus an in-process set (so one replica is
 * covered even when Redis does not answer). A Redis failure never blocks a deploy: the in-process slot and
 * the arrival bound still apply.
 */
@Injectable()
export class DeployGuard {
  private readonly logger = new Logger(DeployGuard.name);
  private readonly local = new Set<string>();

  constructor(@Optional() private readonly redis?: RedisService) {}

  async acquire(projectId: string): Promise<() => Promise<void>> {
    if (this.local.has(projectId)) throw inProgress();
    this.local.add(projectId);
    const token = randomUUID();
    let redisKey: string | null = null;
    try {
      const client = this.redis?.getDurableClient?.();
      if (client) {
        const hour = Math.floor(Date.now() / 3_600_000);
        const rateKey = `fn:deploys:${projectId}:${hour}`;
        const n = await client.incr(rateKey);
        if (n === 1) await client.expire(rateKey, 3_700);
        if (n > DEPLOYS_PER_PROJECT_PER_HOUR) throw rateLimited();
        const key = `fn:deploy-slot:${projectId}`;
        const ok = await client.set(key, token, 'PX', DEPLOY_SLOT_TTL_MS, 'NX');
        if (ok !== 'OK') throw inProgress();
        redisKey = key;
      }
    } catch (err) {
      if (err instanceof HttpException) {
        this.local.delete(projectId);
        throw err;
      }
      this.logger.warn(`Deploy slot for ${projectId} checked in this process only: ${(err as Error)?.message ?? err}`);
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      this.local.delete(projectId);
      if (!redisKey) return;
      try {
        await this.redis!.getDurableClient().eval(RELEASE_IF_OWNER, 1, redisKey, token);
      } catch {
        /* the key expires on its own */
      }
    };
  }
}

function inProgress(): HttpException {
  return new HttpException(
    { statusCode: 409, code: DEPLOY_IN_PROGRESS_CODE, message: 'Another deploy of this project is in progress. Try again when it has finished.' },
    409,
  );
}

function rateLimited(): HttpException {
  return new HttpException(
    {
      statusCode: 429,
      code: DEPLOY_RATE_LIMITED_CODE,
      message: `A project can deploy at most ${DEPLOYS_PER_PROJECT_PER_HOUR} times an hour. Try again later.`, details: { max: DEPLOYS_PER_PROJECT_PER_HOUR },
    },
    429,
  );
}
