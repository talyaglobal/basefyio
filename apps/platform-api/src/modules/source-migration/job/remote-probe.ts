import { HttpException, HttpStatus, Injectable, Logger, Optional, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { randomUUID } from 'crypto';
import type { Queue } from 'bullmq';
import { decryptRequired, encryptRequired } from '../../../common/crypto/field-crypto';
import { RedisService } from '../../redis/redis.service';
import { SOURCE_CONNECT_FAILED } from '../net/connect-failure';
import { migrationWorkerMode } from '../worker/migration-worker-mode';
import { MIGRATION_PROBE_QUEUE } from '../../queue/queue.module';
import { coded, type CodedError } from '../../../common/errors/coded';
import { migrationRefusal } from '../migration-error-codes';

/**
 * Source probes: the short source checks a user waits on (MongoDB validate and the proposal, the MongoDB start
 * check, PostgreSQL validate and start check) run in the migration worker, not in the internet-facing api, whenever a worker exists
 * (MIGRATION_WORKER=off on the api). A hostile source then costs the worker's memory, never the api's.
 *
 *  - The api puts one job on PROBE_QUEUE: the input sealed with `encryptRequired` (as the start job seals its
 *    credentials), removed on completion and on failure, and removed by the api when it gives up on it.
 *  - The worker answers under PROBE_RESULT_PREFIX + job id (short TTL): a value without secrets, or a fixed
 *    status and message. The api polls that key; it never blocks a shared Redis connection.
 *  - The api waits MIGRATION_PROBE_TIMEOUT_MS (25 s). A timeout answers the single connection failure; no worker
 *    alive (its heartbeat key expired) answers 503.
 *
 * MIGRATION_WORKER unset (local, and production until the worker is deployed) keeps running the checks inline.
 */
export const PROBE_QUEUE = MIGRATION_PROBE_QUEUE;
/** Set by every worker consuming PROBE_QUEUE, refreshed every PROBE_HEARTBEAT_MS; expires after PROBE_ALIVE_S. */
export const PROBE_WORKER_KEY = 'migration:probe:worker';
export const PROBE_RESULT_PREFIX = 'migration:probe:result:';
export const PROBE_HEARTBEAT_MS = 10_000;
export const PROBE_ALIVE_S = 30;
export const PROBE_RESULT_TTL_S = 60;
export const DEFAULT_PROBE_TIMEOUT_MS = 25_000;
export const MIGRATIONS_UNAVAILABLE = 'Migrations are temporarily unavailable. Try again shortly.';

export type ProbeKind = 'mongodb-validate' | 'mongodb-start-check' | 'postgres-validate' | 'postgres-start-check' | 'mysql-validate' | 'mysql-start-check' | 'mssql-validate' | 'mssql-start-check' | 'couchbase-validate' | 'couchbase-start-check' | 'pocketbase-validate' | 'pocketbase-start-check' | 'appwrite-validate' | 'appwrite-start-check';
export const PROBE_KINDS: readonly ProbeKind[] = [
  'mongodb-validate',
  'mongodb-start-check',
  'postgres-validate',
  'postgres-start-check',
  'mysql-validate',
  'mysql-start-check',
  'mssql-validate',
  'mssql-start-check',
  'couchbase-validate',
  'couchbase-start-check',
  'pocketbase-validate',
  'pocketbase-start-check',
  'appwrite-validate',
  'appwrite-start-check',
];

export interface ProbeJobData {
  kind: ProbeKind;
  /** The probe input (credentials included), sealed. */
  sealed: string;
  /** Epoch ms after which nobody waits for the answer: the worker skips or abandons the probe. */
  deadlineAt: number;
}

export type ProbeAnswer = { ok: true; value: unknown } | { ok: false; status: number; message: string; code?: string; details?: Record<string, unknown> };

type Env = Record<string, string | undefined>;

/** The api routes source checks through the worker (MIGRATION_WORKER=off); unset and `only` run them inline. */
export function usesRemoteProbe(env: Env = process.env): boolean {
  return migrationWorkerMode(env) === 'off';
}

/** MIGRATION_PROBE_TIMEOUT_MS: how long the api waits for a probe (default 25 s, 1 s to 120 s). */
export function probeTimeoutMs(env: Env = process.env): number {
  const n = Number.parseInt(String(env.MIGRATION_PROBE_TIMEOUT_MS ?? ''), 10);
  return Number.isFinite(n) && n >= 1000 && n <= 120_000 ? n : DEFAULT_PROBE_TIMEOUT_MS;
}

/** MIGRATION_PROBE_CONCURRENCY: probes one worker process runs at once (default 4, 1 to 16). */
export function probeConcurrency(env: Env = process.env): number {
  const n = Number.parseInt(String(env.MIGRATION_PROBE_CONCURRENCY ?? ''), 10);
  return Number.isFinite(n) && n >= 1 && n <= 16 ? n : 4;
}

export function sealProbeInput(input: unknown): string {
  return encryptRequired(JSON.stringify(input));
}

export function unsealProbeInput<T>(sealed: string): T {
  return JSON.parse(decryptRequired(sealed)) as T;
}

/**
 * The answer a probe gives back. An HttpException already carries one of our fixed messages; anything else is a
 * fault of the probe itself and reads as "unavailable", never as server text.
 */
export function toProbeAnswer(err: unknown): ProbeAnswer {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    const raw = typeof body === 'string' ? body : (body as { message?: unknown })?.message;
    const message = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map(String).join('; ') : err.message;
    // The code of the text goes along: the worker made the refusal, the api answers with it.
    const { code, details } = (typeof body === 'object' ? body : {}) as Partial<CodedError>;
    return { ok: false, status: err.getStatus(), message, ...(code ? { code } : {}), ...(details ? { details } : {}) };
  }
  return { ok: false, status: HttpStatus.SERVICE_UNAVAILABLE, message: MIGRATIONS_UNAVAILABLE };
}

/** The value of an answer, or the HttpException it stands for. */
export function fromProbeAnswer<T>(answer: ProbeAnswer): T {
  if (answer.ok) return answer.value as T;
  const status = Number.isInteger(answer.status) && answer.status >= 400 && answer.status < 600 ? answer.status : 503;
  const message = String(answer.message ?? MIGRATIONS_UNAVAILABLE);
  throw new HttpException(answer.code ? coded(answer.code, message, answer.details) : migrationRefusal(message), status);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal Redis surface used here (ioredis). */
interface ProbeRedis {
  exists(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
}

/** The api side: queue a probe and wait for its answer. */
@Injectable()
export class SourceProbeClient {
  private readonly logger = new Logger(SourceProbeClient.name);
  /** Poll interval for the answer key. */
  static POLL_MS = 200;

  constructor(
    @InjectQueue(PROBE_QUEUE) private readonly queue: Queue,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private client(): ProbeRedis {
    if (!this.redis) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
    return this.redis.getDurableClient() as unknown as ProbeRedis;
  }

  async run<T>(kind: ProbeKind, input: unknown, timeoutMs = probeTimeoutMs()): Promise<T> {
    const redis = this.client();
    let alive = 0;
    try {
      alive = Number(await redis.exists(PROBE_WORKER_KEY));
    } catch {
      alive = 0;
    }
    if (!alive) {
      this.logger.warn(`No migration worker is consuming ${PROBE_QUEUE} (heartbeat ${PROBE_WORKER_KEY} missing); answered 503`);
      throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
    }
    const jobId = randomUUID();
    const deadlineAt = Date.now() + timeoutMs;
    const data: ProbeJobData = { kind, sealed: sealProbeInput(input), deadlineAt };
    try {
      await this.queue.add(kind, data, { jobId, attempts: 1, removeOnComplete: true, removeOnFail: true });
    } catch {
      throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
    }
    const key = PROBE_RESULT_PREFIX + jobId;
    while (Date.now() < deadlineAt) {
      await sleep(Math.min(SourceProbeClient.POLL_MS, Math.max(0, deadlineAt - Date.now())));
      let raw: string | null = null;
      try {
        raw = await redis.get(key);
      } catch {
        raw = null;
      }
      if (raw !== null) {
        await redis.del(key).catch(() => 0);
        let answer: ProbeAnswer;
        try {
          answer = JSON.parse(raw) as ProbeAnswer;
        } catch {
          throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
        }
        return fromProbeAnswer<T>(answer);
      }
    }
    // Nobody answered in time: the sealed input must not stay queued. A probe already running is removed by the
    // queue when it ends (removeOnComplete / removeOnFail) and abandons itself at its deadline.
    await this.queue
      .getJob(jobId)
      .then((job) => job?.remove())
      .catch(() => undefined);
    this.logger.warn(`Source probe ${kind} ${jobId} got no answer within ${timeoutMs} ms`);
    throw new BadRequestException(migrationRefusal(SOURCE_CONNECT_FAILED));
  }
}
