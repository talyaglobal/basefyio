import { embeddingPolicySql } from './embedding-rls';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as crypto from 'crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_EMBEDDING_QUEUE } from '../queue/queue.module';
import {
  EmbeddingProviderService,
  type ProviderDescription,
  type ResolvedProvider,
} from '../embedding/providers/embedding-provider.service';
import {
  EMBEDDING_PROVIDER_IDS,
  EmbeddingProviderError,
  isEmbeddingProviderId,
  type EmbedIntent,
} from '../embedding/providers/embedding-provider';
import { PROVIDER_CATALOGUE } from '../embedding/providers/provider-registry';
import { addressGuardEnabled, validateProjectBaseUrl } from '../embedding/providers/provider-http';
import { resolveSafeUrl } from '../flows/flow-url-guard';
import { ProjectEmbeddingService, aiDisabledError } from '../embedding/project-embedding.service';
import {
  buildDisclosure,
  regionFromCode,
  type DataRegion,
  type ProviderDisclosure,
} from '../embedding/providers/disclosure';
import type { SetEmbeddingProviderDto } from './dto/set-embedding-provider.dto';
import { VECTOR_SCAN_SQL, vectorScanCandidates } from '../embedding/vector-scan';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { coded } from '../../common/errors/coded';
import { codeBeside, embeddingStatusCode } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

/** Inputs per provider request (the APIs allow more; keep bodies small). */
const EMBED_BATCH = 100;
const MAX_SEARCH_LIMIT = 100;
/** Keys a search `filter` may name (each must match the stored metadata). */
const MAX_FILTER_KEYS = 10;
/** Ids one delete request may name. */
const MAX_DELETE_IDS = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { aiDisabledError };

/**
 * The search `filter` as one jsonb containment value: a plain object of at
 * most MAX_FILTER_KEYS keys, matched as `metadata @> filter` (every key must
 * be present with an equal value; nested objects match by containment).
 * Null when there is nothing to filter on.
 */
export function metadataFilterJson(filter: unknown): string | null {
  if (filter === undefined || filter === null) return null;
  if (typeof filter !== 'object' || Array.isArray(filter)) {
    throw new BadRequestException('filter must be an object of metadata keys and values');
  }
  const keys = Object.keys(filter);
  if (keys.length === 0) return null;
  if (keys.length > MAX_FILTER_KEYS) {
    throw new BadRequestException(`filter may name at most ${MAX_FILTER_KEYS} metadata keys`);
  }
  return JSON.stringify(filter);
}

/** `threshold`: maximum cosine distance, a finite number from 0 to 2 (default 0.5). */
export function parseThreshold(raw: unknown): number {
  if (raw === undefined || raw === null) return 0.5;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 2) {
    throw new BadRequestException('threshold must be a number from 0 to 2 (maximum cosine distance)');
  }
  return raw;
}

/** `ids` of a delete: a non-empty array of at most MAX_DELETE_IDS UUIDs. */
export function parseEmbeddingIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('ids must be a non-empty array of embedding ids');
  }
  if (raw.length > MAX_DELETE_IDS) {
    throw new BadRequestException(`ids may name at most ${MAX_DELETE_IDS} embeddings per request`);
  }
  raw.forEach((id, i) => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw new BadRequestException(`ids[${i}] must be an embedding id (UUID)`);
    }
  });
  return raw as string[];
}

/** Width of `kb_embeddings.namespace`. */
const MAX_NAMESPACE_LENGTH = 128;

/**
 * What the tables cannot hold is refused before the text goes to the provider: a namespace that is not a string of at
 * most 128 characters, metadata that is not an object, and the NUL character PostgreSQL does not store.
 */
export function checkNamespace(raw: unknown, what = 'namespace'): void {
  if (raw === undefined || raw === null) return;
  if (typeof raw !== 'string' || raw.length > MAX_NAMESPACE_LENGTH || raw.includes('\0')) {
    throw new BadRequestException(`${what} must be a string of at most ${MAX_NAMESPACE_LENGTH} characters`);
  }
}

function checkItem(item: StoreEmbeddingDto, at: string): void {
  if (item.content.includes('\0')) throw new BadRequestException(`${at}.content must not contain the NUL character`);
  checkNamespace(item.namespace, `${at}.namespace`);
  const meta: unknown = item.metadata;
  if (meta === undefined || meta === null) return;
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new BadRequestException(`${at}.metadata must be an object`);
  if (/(^|[^\\])(\\\\)*\\u0000/.test(JSON.stringify(meta))) {
    throw new BadRequestException(`${at}.metadata must not contain the NUL character`);
  }
}

/** Width of `kb_embeddings_store.embedding` as the bootstrap SQL creates it. */
const DEFAULT_STORE_DIMENSIONS = 1536;
const STORE_DIMENSIONS_TTL_MS = 10 * 60 * 1000;
/** Rows per page while re-embedding a project's store. */
const REEMBED_PAGE = 100;
/** A RUNNING state older than this belongs to a worker that died; a new run may start. */
const REEMBED_STALE_MS = 10 * 60 * 1000;
/** BullMQ job name on TENANT_EMBEDDING_QUEUE. */
export const REEMBED_JOB = 'reembed';

/** Serialize a JS number[] to the `[x,y,...]` literal PostgreSQL vector cast expects. */
function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

export interface TenantEmbeddingRecord {
  id: string;
  contentHash: string;
  namespace: string;
  content: string;
  metadata: Record<string, unknown> | null;
  tokenCount: number | null;
  createdAt: string;
}

export interface TenantSimilarityResult {
  id: string;
  namespace: string;
  content: string;
  metadata: Record<string, unknown> | null;
  distance: number;
  score: number;
}

export interface StoreEmbeddingDto {
  content: string;
  namespace?: string;
  metadata?: Record<string, unknown>;
}

export interface SearchEmbeddingDto {
  query: string;
  namespace?: string;
  threshold?: number;
  limit?: number;
  filter?: Record<string, unknown>;
}

/** Progress of the last in-place re-embed, persisted on Project.embeddingReembedState. */
export interface ReembedState {
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  done: number;
  total: number;
  /** modelTag the vectors are (being) rewritten with. */
  model: string;
  startedAt?: string;
  updatedAt: string;
  finishedAt?: string;
  error?: string;
  errorCode?: TextCode;
}

const withErrorCode = (state: ReembedState | null) => state && { ...state, ...codeBeside('errorCode', embeddingStatusCode, state.error) };

export interface TenantEmbeddingStatus {
  pgvectorEnabled: boolean;
  pgvectorEnabledAt: Date | null;
  hasApiKey: boolean;
  embeddingCount: number | null;
  provider: string;
  providerName: string;
  model: string;
  modelTag: string;
  configSource: 'project' | 'platform';
  keySource: 'project' | 'platform' | 'none';
  requiresApiKey: boolean;
  /** The project's custom endpoint, when one is set (never carries credentials). */
  baseUrl: string | null;
  dimensions: number | null;
  storedDimensions: number | null;
  padded: boolean;
  dataRegion: DataRegion;
  reembed: ReembedState | null;
  /** The project may compute embeddings with the platform's key (Pro plan and above), or uses its own key. */
  platformKeyAllowed: boolean;
  /** Daily platform-key token limit, today's use and its reset; null on the project's own key. */
  dailyTokens: { limit: number | null; used: number | null; resetsAt: string | null } | null;
}

/** Tables pgvector creates in the project database; kept when pgvector is disabled. */
const EMBEDDING_TABLES = ['kb_embeddings', 'kb_embeddings_store'] as const;

export interface DisablePgvectorResult {
  /** True when the embedding tables and their rows were left in place. */
  dataPreserved: boolean;
  /** Embedding tables still present in the project database. */
  tables: string[];
  extensionKept: boolean;
  note: string;
}

export interface SetProviderResult {
  provider: string;
  model: string;
  dimensions: number;
  storedDimensions: number | null;
  padded: boolean;
  reembed: { queued: boolean; total: number };
  /** The project key was for the previous vendor and was removed with the switch (#24). */
  keyCleared: boolean;
}

type ProjectRow = {
  id: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  dbPassword: string;
  dbName: string;
  pgvectorEnabled: boolean;
  pgvectorEnabledAt: Date | null;
  embeddingApiKey: string | null;
  embeddingProvider: string | null;
  embeddingModel: string | null;
  embeddingBaseUrl: string | null;
  embeddingReembedState: unknown;
  teamId: string;
  databaseType?: 'RELATIONAL' | 'NOSQL';
};

@Injectable()
export class TenantEmbeddingService {
  private readonly logger = new Logger(TenantEmbeddingService.name);
  private bootstrapSqlCache: string | null = null;
  private readonly policiesEnsured = new Set<string>();
  private readonly storeDimensionsCache = new Map<string, { dims: number; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly providers: EmbeddingProviderService,
    @InjectQueue(TENANT_EMBEDDING_QUEUE) private readonly queue: Queue,
    private readonly projectEmbedding: ProjectEmbeddingService,
  ) {}

  /* ──────────────── pgvector enable / disable ──────────────── */

  /**
   * Enable pgvector on a project's database: runs the bootstrap SQL that
   * creates the vector extension, embedding tables, indexes, and grants.
   *
   * CREATE EXTENSION requires superuser privileges, so we connect with the
   * platform admin credentials (same approach as RLS bootstrap).
   */
  async enablePgvector(projectId: string): Promise<void> {
    const project = await this.getProject(projectId);

    if (project.pgvectorEnabled) {
      // Already enabled: re-running the enable (dashboard or CLI) repairs the row-level security
      // policies of projects whose tables came up with RLS on and no policy (#embeddings-rls).
      await this.ensureEmbeddingPolicies(project);
      this.logger.log(`pgvector already enabled for project ${projectId}`);
      return;
    }

    const adminPool = this.adminPoolForProjectDb(project.dbName);
    try {
      const sql = this.loadBootstrapSql();
      await adminPool.query(sql);
      await adminPool.query(embeddingPolicySql(project.dbUser));

      await this.prisma.project.update({
        where: { id: projectId },
        data: { pgvectorEnabled: true, pgvectorEnabledAt: new Date() },
      });

      this.logger.log(`pgvector enabled for project ${projectId}`);
    } catch (err: any) {
      this.logger.error(
        `Failed to enable pgvector for project ${projectId}: ${err.message}`,
        err.stack,
      );
      throw new InternalServerErrorException(
        coded('PGVECTOR_ENABLE_FAILED', `Failed to enable pgvector: ${err.message}`, { reason: err.message }),
      );
    } finally {
      await adminPool.end();
    }
  }

  /**
   * Disable pgvector on a project. By default nothing is deleted: kb_embeddings,
   * kb_embeddings_store and the `vector` extension stay in the project database
   * so re-enabling brings the embeddings back; API calls are rejected while disabled.
   * Only an explicit `dropData: true` removes the two tables (the extension is
   * always kept, the project's own tables may use it).
   */
  async disablePgvector(
    projectId: string,
    opts: { dropData?: boolean } = {},
  ): Promise<DisablePgvectorResult> {
    const dropData = opts.dropData === true;
    if (dropData) {
      const project = await this.getProject(projectId);
      const adminPool = this.adminPoolForProjectDb(project.dbName);
      try {
        await adminPool.query(
          `DROP TABLE IF EXISTS ${EMBEDDING_TABLES.map((t) => `"${t}"`).reverse().join(', ')}`,
        );
      } catch (err: any) {
        this.logger.error(
          `Failed to remove the embedding tables for project ${projectId}: ${err.message}`,
          err.stack,
        );
        throw new InternalServerErrorException(
          coded('PGVECTOR_DISABLE_FAILED', `Failed to remove the embedding tables: ${err.message}. pgvector was not disabled.`, { reason: err.message }),
        );
      } finally {
        await adminPool.end();
      }
    }
    await this.prisma.project.update({
      where: { id: projectId },
      data: { pgvectorEnabled: false },
    });
    this.logger.log(
      `pgvector disabled for project ${projectId}${dropData ? ' (embedding tables removed)' : ''}`,
    );
    return dropData
      ? {
          dataPreserved: false,
          tables: [],
          extensionKept: true,
          note: 'pgvector is disabled. The embedding tables kb_embeddings and kb_embeddings_store were removed (dropData=true); the vector extension was kept. Enabling pgvector again creates empty tables.',
        }
      : {
          dataPreserved: true,
          tables: [...EMBEDDING_TABLES],
          extensionKept: true,
          note: 'pgvector is disabled. Your embedding data is kept: the tables kb_embeddings and kb_embeddings_store and the vector extension stay in the database, and enabling pgvector again brings the embeddings back. To delete the data as well, repeat the request with dropData=true.',
        };
  }

  /** Set a per-project provider API key (or clear it to fall back to the platform key). */
  async setEmbeddingApiKey(
    projectId: string,
    apiKey: string | null,
  ): Promise<void> {
    const key = typeof apiKey === 'string' ? apiKey.trim() : null;
    if (typeof apiKey === 'string' && !key) throw new BadRequestException(coded('EMBEDDING_KEY_EMPTY', 'apiKey must not be empty; send null to clear it'));
    if (key) {
      // One tiny request with the key before it is stored (#24): a wrong key is
      // refused here, not at the first embedding request.
      const project = await this.getProject(projectId);
      const candidate = this.resolveProvider({ ...project, embeddingApiKey: key });
      try {
        await this.providers.probe(candidate, { fresh: true });
      } catch (err) {
        if (err instanceof EmbeddingProviderError) {
          throw new BadRequestException(
            coded('EMBEDDING_KEY_NOT_SAVED', `${PROVIDER_CATALOGUE[err.provider].name} did not accept this key: ${err.message}. The key was not saved.`, { provider: PROVIDER_CATALOGUE[err.provider].name, reason: err.message }),
          );
        }
        throw err;
      }
      apiKey = key;
    }
    await this.prisma.project.update({
      where: { id: projectId },
      data: { embeddingApiKey: apiKey },
    });
  }

  /* ──────────────── store embeddings ──────────────── */

  async store(
    projectId: string,
    dto: StoreEmbeddingDto,
  ): Promise<TenantEmbeddingRecord> {
    const [record] = await this.storeBatch(projectId, [dto]);
    return record;
  }

  /**
   * Store many chunks over one connection pool. Existing (content, namespace)
   * pairs are returned as-is; the rest are embedded EMBED_BATCH at a time and
   * written one transaction per item, so a failed vector insert can never
   * leave a metadata row behind that dedup would later return without a vector.
   * Results are in input order.
   */
  async storeBatch(
    projectId: string,
    items: StoreEmbeddingDto[],
  ): Promise<TenantEmbeddingRecord[]> {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Body must be { items: [{ content, namespace?, metadata? }] }');
    }
    items.forEach((item, i) => {
      if (typeof item?.content !== 'string' || item.content.trim() === '') {
        throw new BadRequestException(`items[${i}].content must be a non-empty string`);
      }
      checkItem(item, `items[${i}]`);
    });
    if (items.length === 0) return [];

    const { project, resolved } = await this.getProjectWithEmbedding(projectId);
    const prepared = items.map((item) => {
      const namespace = item.namespace || 'default';
      return { ...item, namespace, hash: this.sha256(item.content + '::' + namespace) };
    });

    const pool = this.projectPool(project);
    try {
      const existing = await pool.query<any>(
        `SELECT e.id, e.content_hash, e.namespace, e.content, e.metadata, e.token_count, e.created_at
         FROM kb_embeddings e
         JOIN kb_embeddings_store es ON es.id = e.id
         WHERE (e.content_hash, e.namespace) IN (
           SELECT * FROM unnest($1::varchar[], $2::varchar[])
         )`,
        [prepared.map((p) => p.hash), prepared.map((p) => p.namespace)],
      );
      const byKey = new Map<string, TenantEmbeddingRecord>(
        existing.rows.map((r) => [`${r.content_hash}::${r.namespace}`, this.mapRow(r)]),
      );

      // Same text twice in one request: embed it once.
      const missing = [
        ...new Map(
          prepared
            .filter((p) => !byKey.has(`${p.hash}::${p.namespace}`))
            .map((p) => [`${p.hash}::${p.namespace}`, p]),
        ).values(),
      ];

      const targetDimensions =
        missing.length > 0 ? await this.storeDimensions(project, pool) : null;
      for (let i = 0; i < missing.length; i += EMBED_BATCH) {
        const slice = missing.slice(i, i + EMBED_BATCH);
        const embeddings = await this.generateEmbeddings(
          project,
          resolved,
          slice.map((p) => p.content),
          'document',
          targetDimensions,
        );

        for (let j = 0; j < slice.length; j++) {
          const item = slice[j];
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            // A metadata row without a vector (left by an older, non-transactional
            // write) is replaced rather than returned as a hit.
            const insert = await client.query<any>(
              `INSERT INTO kb_embeddings (content_hash, namespace, content, metadata, token_count)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (content_hash, namespace) DO UPDATE
                 SET content = EXCLUDED.content,
                     metadata = EXCLUDED.metadata,
                     token_count = EXCLUDED.token_count,
                     updated_at = NOW()
               RETURNING id, content_hash, namespace, content, metadata, token_count, created_at`,
              [
                item.hash,
                item.namespace,
                item.content,
                item.metadata ? JSON.stringify(item.metadata) : null,
                embeddings[j].tokenCount,
              ],
            );
            const record = insert.rows[0];
            await client.query(
              `INSERT INTO kb_embeddings_store (id, embedding)
               VALUES ($1, $2::vector)
               ON CONFLICT (id) DO UPDATE SET embedding = EXCLUDED.embedding`,
              [record.id, toVectorLiteral(embeddings[j].vector)],
            );
            await client.query('COMMIT');
            byKey.set(`${item.hash}::${item.namespace}`, this.mapRow(record));
          } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
          } finally {
            client.release();
          }
        }
      }

      return prepared.map((p) => byKey.get(`${p.hash}::${p.namespace}`)!);
    } finally {
      await pool.end();
    }
  }

  /* ──────────────── search embeddings ──────────────── */

  async search(
    projectId: string,
    dto: SearchEmbeddingDto,
  ): Promise<TenantSimilarityResult[]> {
    const { query, namespace } = dto;
    if (typeof query !== 'string' || query.trim() === '') {
      throw new BadRequestException('query must be a non-empty string');
    }
    checkNamespace(namespace);
    const threshold = parseThreshold(dto.threshold);
    const filterJson = metadataFilterJson(dto.filter);
    const limit = Math.min(Math.max(Math.trunc(Number(dto.limit ?? 10)) || 10, 1), MAX_SEARCH_LIMIT);

    const { project, resolved } = await this.getProjectWithEmbedding(projectId);

    const pool = this.projectPool(project);
    try {
      const targetDimensions = await this.storeDimensions(project, pool);
      const [embedding] = await this.generateEmbeddings(project, resolved, [query], 'query', targetDimensions);

      const conditions: string[] = [];
      const params: unknown[] = [toVectorLiteral(embedding.vector), threshold];

      if (namespace) {
        params.push(namespace);
        conditions.push(`e.namespace = $${params.length}`);
      }

      if (filterJson) {
        // One containment test for the whole filter: every key must match.
        params.push(filterJson);
        conditions.push(`e.metadata @> $${params.length}::jsonb`);
      }

      params.push(limit);
      const limitPlaceholder = `$${params.length}`;

      // The nearest rows first, the threshold on those: the same answer as a threshold in the inner WHERE, which
      // would keep the index scan going through rows that are only farther away (vector-scan.ts).
      const sql = `
        SELECT * FROM (
          SELECT
            e.id,
            e.namespace,
            e.content,
            e.metadata,
            (es.embedding <=> $1::vector) AS distance
          FROM kb_embeddings_store es
          JOIN kb_embeddings e ON e.id = es.id
          ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
          ORDER BY es.embedding <=> $1::vector
          LIMIT ${limitPlaceholder}
        ) nearest
        WHERE distance < $2
        ORDER BY distance
      `;

      const rows = await this.nearest(pool, sql, params, limit);
      return rows.map((r) => ({
        id: r.id,
        namespace: r.namespace,
        content: r.content,
        metadata: r.metadata,
        distance: Number(r.distance),
        score: 1 - Number(r.distance),
      }));
    } finally {
      await pool.end();
    }
  }

  /** One similarity query with the wider index scan of vector-scan.ts. */
  private async nearest(
    pool: Pool,
    sql: string,
    params: unknown[],
    limit: number,
  ): Promise<Array<Omit<TenantSimilarityResult, 'score'>>> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(VECTOR_SCAN_SQL, [vectorScanCandidates(limit)]);
      const result = await client.query<Omit<TenantSimilarityResult, 'score'>>(sql, params);
      await client.query('COMMIT');
      return result.rows;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /* ──────────────── delete embeddings ──────────────── */

  async deleteByIds(projectId: string, ids: string[]): Promise<number> {
    ids = parseEmbeddingIds(ids);
    const { project } = await this.getProjectWithEmbedding(projectId);
    const pool = this.projectPool(project);
    try {
      const result = await pool.query(
        `DELETE FROM kb_embeddings WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      return result.rowCount ?? 0;
    } finally {
      await pool.end();
    }
  }

  async deleteByNamespace(
    projectId: string,
    namespace: string,
  ): Promise<number> {
    if (typeof namespace !== 'string' || !namespace) throw new BadRequestException('namespace is required');
    checkNamespace(namespace);
    const { project } = await this.getProjectWithEmbedding(projectId);
    const pool = this.projectPool(project);
    try {
      const result = await pool.query(
        `DELETE FROM kb_embeddings WHERE namespace = $1`,
        [namespace],
      );
      return result.rowCount ?? 0;
    } finally {
      await pool.end();
    }
  }

  /* ──────────────── status / info ──────────────── */

  async getStatus(projectId: string): Promise<TenantEmbeddingStatus> {
    const project = await this.getProject(projectId);

    let embeddingCount: number | null = null;
    let storedDimensions: number | null = null;
    if (project.pgvectorEnabled) {
      const pool = this.projectPool(project);
      try {
        const result = await pool.query<{ count: string }>(
          `SELECT COUNT(*) AS count FROM kb_embeddings`,
        );
        embeddingCount = parseInt(result.rows[0].count, 10);
        storedDimensions = await this.storeDimensions(project, pool);
      } catch {
        // Tables might not exist yet if pgvector was marked but bootstrap failed
        embeddingCount = null;
      } finally {
        await pool.end();
      }
    }

    const measured = await this.describeAndMeasure(project, storedDimensions);
    const disclosure = this.disclosureFor(project, measured);
    const usage = await this.projectEmbedding.platformKeyUsage(project);

    return {
      pgvectorEnabled: project.pgvectorEnabled,
      pgvectorEnabledAt: project.pgvectorEnabledAt,
      hasApiKey: measured.hasApiKey,
      embeddingCount,
      provider: measured.desc.config.provider,
      providerName: measured.entry.name,
      model: disclosure.provider.model,
      modelTag: measured.desc.tag,
      configSource: measured.desc.source,
      keySource: measured.desc.keySource,
      requiresApiKey: measured.entry.requiresApiKey,
      baseUrl: project.embeddingProvider ? project.embeddingBaseUrl : null,
      dimensions: measured.dimensions,
      storedDimensions,
      padded: disclosure.provider.padded,
      dataRegion: disclosure.dataRegion,
      reembed: withErrorCode(this.reembedState(project)),
      platformKeyAllowed: usage.platformKeyAllowed,
      dailyTokens: usage.platformKey ? { limit: usage.limit, used: usage.used, resetsAt: usage.resetsAt } : null,
    };
  }

  /**
   * Which provider, model and country this project's text goes to, with the
   * retention statement for that provider. Safe for anon-key callers: it
   * carries no key and no URL beyond the endpoint host.
   */
  async getDisclosure(projectId: string): Promise<ProviderDisclosure> {
    const project = await this.getProject(projectId);
    const storedDimensions = project.pgvectorEnabled
      ? await this.storeDimensions(project).catch(() => null)
      : null;
    const measured = await this.describeAndMeasure(project, storedDimensions);
    return this.disclosureFor(project, measured);
  }

  /** Providers the dashboard can offer, with which platform keys exist (never the keys). */
  getProviderCatalogue() {
    const settings = this.providers.settings();
    const hostRegion = regionFromCode(settings.hostRegion);
    return {
      platformProvider: settings.primary.provider,
      platformModel:
        settings.primary.model || PROVIDER_CATALOGUE[settings.primary.provider].defaultModel,
      hostRegion,
      allowPrivateBaseUrl: settings.allowPrivateBaseUrl,
      reembedMaxRows: settings.reembedMaxRows,
      providers: EMBEDDING_PROVIDER_IDS.map((id) => {
        const entry = PROVIDER_CATALOGUE[id];
        return {
          id,
          name: entry.name,
          defaultModel: entry.defaultModel,
          requiresApiKey: entry.requiresApiKey,
          keyEnvVar: entry.keyEnvVar,
          supportsBaseUrl: entry.supportsBaseUrl,
          platformKeyAvailable: !!settings.keys[id],
          selfHosted: entry.disclosure.selfHosted,
          dataRegion: entry.disclosure.selfHosted ? hostRegion : entry.disclosure.dataRegion,
        };
      }),
    };
  }

  /* ──────────────── provider selection ──────────────── */

  /**
   * Switch the project's embedding provider / model / endpoint.
   *
   * The candidate is probed first (one tiny request proves the key, the host
   * and the model and tells us the vector width). Then the dimension rules:
   * wider than the store → refused; narrower → stored zero-padded; a model
   * change while vectors exist → refused unless the caller confirms the
   * in-place re-embed (`reembed: true`), which is queued after the switch.
   */
  async setProvider(projectId: string, dto: SetEmbeddingProviderDto): Promise<SetProviderResult> {
    const project = await this.getProject(projectId);
    const settings = this.providers.settings();

    const providerId = dto.provider ?? null;
    if (providerId !== null && !isEmbeddingProviderId(providerId)) {
      throw new BadRequestException(
        `provider must be one of ${EMBEDDING_PROVIDER_IDS.join(', ')} or null`,
      );
    }
    const model = dto.model?.trim() || null;
    if (model && !/^[\w.:@/-]{1,120}$/.test(model)) {
      throw new BadRequestException(coded('EMBEDDING_MODEL_NAME_INVALID', 'model may only contain letters, digits, ".", ":", "@", "/", "-" and "_"'));
    }
    const baseUrl = dto.baseUrl?.trim() || null;
    if (baseUrl) validateProjectBaseUrl(baseUrl, settings.allowPrivateBaseUrl);
    // The name must resolve to public addresses too, not only look like a public host.
    if (baseUrl && !settings.allowPrivateBaseUrl && addressGuardEnabled()) {
      try {
        await resolveSafeUrl(baseUrl);
      } catch {
        throw new BadRequestException(coded('EMBEDDING_BASE_URL_PRIVATE', 'Private and plain-http endpoints are not allowed. Use a public https URL.'));
      }
    }
    if (providerId === null && (model || baseUrl)) {
      throw new BadRequestException(coded('EMBEDDING_MODEL_NEEDS_PROVIDER', 'model and baseUrl need a provider; omit them to use the platform default'));
    }

    // The project key belongs to one vendor (#24). Switching vendor drops it (an
    // OpenAI key is no use to Cohere) unless the caller sends the new vendor's
    // key with the switch; it is then tried with the probe below and saved with it.
    if (typeof dto.apiKey === 'string' && !dto.apiKey.trim()) {
      throw new BadRequestException(coded('EMBEDDING_KEY_EMPTY', 'apiKey must not be empty; send null to clear it'));
    }
    const givenKey = dto.apiKey === undefined ? undefined : dto.apiKey?.trim() || null;
    const fieldsWithoutKey = {
      ...project,
      embeddingProvider: providerId,
      embeddingModel: providerId ? model : null,
      embeddingBaseUrl: providerId ? baseUrl : null,
      embeddingApiKey: null,
    };
    const vendorBefore = this.providers.describeProject(project).config.provider;
    const vendorAfter = this.providers.describeProject(fieldsWithoutKey).config.provider;
    const keyAfter =
      givenKey !== undefined ? givenKey : vendorBefore === vendorAfter ? project.embeddingApiKey ?? null : null;
    const keyCleared = !!project.embeddingApiKey && keyAfter === null && givenKey === undefined;
    // A custom endpoint is only ever used with the project's own key (the platform's keys stay
    // on the platform's endpoints), so refuse it here, before any request is made.
    if (providerId && baseUrl && PROVIDER_CATALOGUE[providerId].requiresApiKey && !keyAfter?.trim()) {
      throw new BadRequestException(
        coded('EMBEDDING_ENDPOINT_NEEDS_KEY', `A custom endpoint needs its own API key. Send your ${PROVIDER_CATALOGUE[providerId].name} key with this change, or remove the base URL to use the default endpoint.`, { provider: PROVIDER_CATALOGUE[providerId].name }),
      );
    }
    const candidateFields = { ...fieldsWithoutKey, embeddingApiKey: keyAfter };
    const candidate = this.resolveProvider(candidateFields);
    let probed: { dimensions: number; model: string };
    try {
      probed = await this.providers.probe(candidate, { fresh: true });
    } catch (err) {
      if (err instanceof EmbeddingProviderError) {
        throw new BadRequestException(
          coded('EMBEDDING_CONFIG_REJECTED', `${PROVIDER_CATALOGUE[err.provider].name} did not accept this configuration: ${err.message}`, { provider: PROVIDER_CATALOGUE[err.provider].name, reason: err.message }),
        );
      }
      throw err;
    }

    let storedDimensions: number | null = null;
    let existingVectors = 0;
    let estimatedTokens = 0;
    if (project.pgvectorEnabled) {
      const pool = this.projectPool(project);
      try {
        storedDimensions = await this.storeDimensions(project, pool);
        const counts = await pool.query<{ n: string; tokens: string }>(
          `SELECT (SELECT COUNT(*) FROM kb_embeddings_store) AS n,
                  (SELECT COALESCE(SUM(token_count), 0) FROM kb_embeddings) AS tokens`,
        );
        existingVectors = parseInt(counts.rows[0]?.n ?? '0', 10) || 0;
        estimatedTokens = parseInt(counts.rows[0]?.tokens ?? '0', 10) || 0;
      } catch {
        // Store not provisioned yet — nothing to protect.
      } finally {
        await pool.end();
      }
    }

    if (storedDimensions && probed.dimensions > storedDimensions) {
      throw new ConflictException({
        code: 'EMBEDDING_DIMENSION_TOO_LARGE',
        message: `${candidate.tag} produces ${probed.dimensions}-dimensional vectors but this project's vector store holds ${storedDimensions}. Choose a model with at most ${storedDimensions} dimensions.`, details: { model: candidate.tag, dimensions: probed.dimensions, max: storedDimensions },
      });
    }

    const currentTag = this.providers.describeProject(project).tag;
    const modelChanges = currentTag !== candidate.tag;
    const needsReembed = project.pgvectorEnabled && existingVectors > 0 && modelChanges;
    if (needsReembed && !dto.reembed) {
      throw new ConflictException({
        code: 'EMBEDDING_MODEL_CHANGE_REQUIRES_REEMBED',
        message: `This project holds ${existingVectors.toLocaleString('en-US')} vector(s) made with ${currentTag}. Switching to ${candidate.tag} re-embeds all of them (about ${estimatedTokens.toLocaleString('en-US')} tokens) and search relevance is reduced until that finishes. Confirm the re-embed, or delete the existing embeddings first.`,
      });
    }
    if (needsReembed && existingVectors > settings.reembedMaxRows) {
      throw new ConflictException({
        code: 'EMBEDDING_REEMBED_TOO_LARGE',
        message: `This project holds ${existingVectors.toLocaleString('en-US')} vectors, above the re-embed limit of ${settings.reembedMaxRows.toLocaleString('en-US')} (EMBEDDING_REEMBED_MAX_ROWS). Delete embeddings by namespace first, or raise the limit on the server.`, details: { vectors: existingVectors, max: settings.reembedMaxRows },
      });
    }

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        embeddingProvider: candidateFields.embeddingProvider,
        embeddingModel: candidateFields.embeddingModel,
        embeddingBaseUrl: candidateFields.embeddingBaseUrl,
        embeddingApiKey: candidateFields.embeddingApiKey,
      },
    });
    this.logger.log(
      `Project ${projectId} embedding provider set to ${candidate.tag}` +
        (needsReembed ? ` (re-embedding ${existingVectors} vectors)` : ''),
    );

    const reembed = needsReembed
      ? await this.startReembed(projectId)
      : { queued: false, total: existingVectors };

    return {
      provider: candidate.config.provider,
      model: candidate.provider.model,
      dimensions: probed.dimensions,
      storedDimensions,
      padded: storedDimensions != null && probed.dimensions < storedDimensions,
      reembed,
      keyCleared,
    };
  }

  /* ──────────────── re-embed ──────────────── */

  /** Queue an in-place re-embed of every vector in the project's store. */
  async startReembed(projectId: string): Promise<{ queued: boolean; total: number }> {
    const { project, resolved } = await this.getProjectWithEmbedding(projectId);
    const state = this.reembedState(project);
    if (
      state &&
      (state.status === 'RUNNING' || state.status === 'QUEUED') &&
      Date.now() - Date.parse(state.updatedAt) < REEMBED_STALE_MS
    ) {
      throw new ConflictException({
        code: 'EMBEDDING_REEMBED_RUNNING',
        message: `A re-embed is already in progress (${state.done}/${state.total}).`, details: { done: state.done, total: state.total },
      });
    }

    const pool = this.projectPool(project);
    let total = 0;
    try {
      total = await this.countVectors(pool);
    } finally {
      await pool.end();
    }

    const max = this.providers.settings().reembedMaxRows;
    if (total > max) {
      throw new ConflictException({
        code: 'EMBEDDING_REEMBED_TOO_LARGE',
        message: `This project holds ${total.toLocaleString('en-US')} vectors, above the re-embed limit of ${max.toLocaleString('en-US')} (EMBEDDING_REEMBED_MAX_ROWS). Delete embeddings by namespace first, or raise the limit on the server.`, details: { vectors: total, max },
      });
    }

    const now = new Date().toISOString();
    if (total === 0) {
      await this.writeReembedState(projectId, {
        status: 'COMPLETED',
        done: 0,
        total: 0,
        model: resolved.tag,
        startedAt: now,
        updatedAt: now,
        finishedAt: now,
      });
      return { queued: false, total: 0 };
    }

    await this.writeReembedState(projectId, {
      status: 'QUEUED',
      done: 0,
      total,
      model: resolved.tag,
      updatedAt: now,
    });
    try {
      await this.queue.add(
        REEMBED_JOB,
        { projectId },
        {
          jobId: `reembed-${projectId}`,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (err: any) {
      await this.writeReembedState(projectId, {
        status: 'FAILED',
        done: 0,
        total,
        model: resolved.tag,
        updatedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        error: `Could not queue the re-embed job: ${err?.message ?? err}`,
      });
      throw new InternalServerErrorException(coded('EMBEDDING_REEMBED_QUEUE_FAILED', 'Could not queue the re-embed job. Try again later.'));
    }
    return { queued: true, total };
  }

  /**
   * Worker body: rewrite every vector in `kb_embeddings_store` with the
   * project's current provider, page by page, recording progress on the
   * project. Never throws — the outcome lands in the persisted state so a
   * costly job is never retried blindly.
   */
  async reembedProject(projectId: string): Promise<ReembedState> {
    let project: ProjectRow;
    let resolved: ResolvedProvider;
    try {
      ({ project, resolved } = await this.getProjectWithEmbedding(projectId));
    } catch (err: any) {
      const message = err?.message ?? String(err);
      this.logger.error(`Re-embed for project ${projectId} could not start: ${message}`);
      const now = new Date().toISOString();
      return this.writeReembedState(projectId, {
        status: 'FAILED',
        done: 0,
        total: 0,
        model: '',
        updatedAt: now,
        finishedAt: now,
        error: message,
      }).catch(() => ({
        status: 'FAILED' as const,
        done: 0,
        total: 0,
        model: '',
        updatedAt: now,
        finishedAt: now,
        error: message,
      }));
    }

    const startedAt = new Date().toISOString();
    const pool = this.projectPool(project);
    let done = 0;
    let total = 0;
    try {
      const targetDimensions = await this.storeDimensions(project, pool);
      total = await this.countVectors(pool);
      await this.writeReembedState(projectId, {
        status: 'RUNNING',
        done,
        total,
        model: resolved.tag,
        startedAt,
        updatedAt: new Date().toISOString(),
      });

      let cursor: string | null = null;
      for (;;) {
        const page: { rows: Array<{ id: string; content: string }> } = cursor
          ? await pool.query<{ id: string; content: string }>(
              `SELECT e.id, e.content
                 FROM kb_embeddings e
                 JOIN kb_embeddings_store es ON es.id = e.id
                WHERE e.id > $1
                ORDER BY e.id
                LIMIT $2`,
              [cursor, REEMBED_PAGE],
            )
          : await pool.query<{ id: string; content: string }>(
              `SELECT e.id, e.content
                 FROM kb_embeddings e
                 JOIN kb_embeddings_store es ON es.id = e.id
                ORDER BY e.id
                LIMIT $1`,
              [REEMBED_PAGE],
            );
        if (page.rows.length === 0) break;

        // Shared path: per-project daily budget, provider-error mapping, token count.
        const out = await this.projectEmbedding.embedForProject(
          project,
          page.rows.map((r) => r.content),
          { intent: 'document', targetDimensions, resolved, mapErrors: false },
        );
        const perItem =
          out.tokenCount != null ? Math.round(out.tokenCount / page.rows.length) : null;

        for (let i = 0; i < page.rows.length; i++) {
          const row = page.rows[i];
          await pool.query(
            `UPDATE kb_embeddings_store SET embedding = $2::vector WHERE id = $1`,
            [row.id, toVectorLiteral(out.vectors[i])],
          );
          if (perItem != null) {
            await pool.query(
              `UPDATE kb_embeddings SET token_count = $2, updated_at = NOW() WHERE id = $1`,
              [row.id, perItem],
            );
          }
        }

        done += page.rows.length;
        cursor = page.rows[page.rows.length - 1].id;
        await this.writeReembedState(projectId, {
          status: 'RUNNING',
          done,
          total: Math.max(total, done),
          model: resolved.tag,
          startedAt,
          updatedAt: new Date().toISOString(),
        });
      }

      const finishedAt = new Date().toISOString();
      this.logger.log(`Re-embedded ${done} vector(s) for project ${projectId} with ${resolved.tag}`);
      return await this.writeReembedState(projectId, {
        status: 'COMPLETED',
        done,
        total: Math.max(total, done),
        model: resolved.tag,
        startedAt,
        updatedAt: finishedAt,
        finishedAt,
      });
    } catch (err: any) {
      const message = String(err?.message ?? err).slice(0, 2000);
      this.logger.error(`Re-embed failed for project ${projectId} after ${done} row(s): ${message}`);
      const finishedAt = new Date().toISOString();
      return await this.writeReembedState(projectId, {
        status: 'FAILED',
        done,
        total: Math.max(total, done),
        model: resolved.tag,
        startedAt,
        updatedAt: finishedAt,
        finishedAt,
        error: message,
      }).catch(() => ({
        status: 'FAILED' as const,
        done,
        total,
        model: resolved.tag,
        startedAt,
        updatedAt: finishedAt,
        finishedAt,
        error: message,
      }));
    } finally {
      await pool.end();
    }
  }

  /* ──────────────── private helpers ──────────────── */

  private async getProject(projectId: string): Promise<ProjectRow> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: {
        id: true,
        dbHost: true,
        dbPort: true,
        dbUser: true,
        dbPassword: true,
        dbName: true,
        pgvectorEnabled: true,
        pgvectorEnabledAt: true,
        embeddingApiKey: true,
        embeddingProvider: true,
        embeddingModel: true,
        embeddingBaseUrl: true,
        embeddingReembedState: true,
        teamId: true,
        databaseType: true,
      },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    return project as ProjectRow;
  }

  /**
   * The project with pgvector enabled and a usable provider. A missing key
   * surfaces as 400 with the provider's env var named, as before.
   */
  private async getProjectWithEmbedding(
    projectId: string,
  ): Promise<{ project: ProjectRow; resolved: ResolvedProvider }> {
    const project = await this.getProject(projectId);
    if (!project.pgvectorEnabled) {
      // Not blocked by database type; a document project just gets pointed at the right API.
      const hint =
        project.databaseType === 'NOSQL'
          ? ' For vectors stored with Data Engine records, use the Data Engine vector routes (PUT /api/v1/projects/:projectId/entities/:entity/vector-config).'
          : '';
      throw new BadRequestException(
        `pgvector is not enabled for this project. Enable it first via the admin API.${hint}`,
      );
    }
    // First use of a project in this process: make sure the platform's RLS policy exists on the two tables
    // (they can come up with row-level security on and no policy; see embedding-rls.ts). Remembered only
    // after it ran, so a failed attempt is tried again on the next request.
    if (!this.policiesEnsured.has(project.id)) {
      if (await this.ensureEmbeddingPolicies(project)) this.policiesEnsured.add(project.id);
    }
    const resolved = this.resolveProvider(project);
    return { project, resolved };
  }

  /** forProject, with the AI switch answered as 403 AI_DISABLED instead of a 500. */
  private resolveProvider(fields: Parameters<EmbeddingProviderService['forProject']>[0]): ResolvedProvider {
    return this.projectEmbedding.resolve(fields);
  }

  private async describeAndMeasure(project: ProjectRow, storedDimensions: number | null) {
    const desc: ProviderDescription = this.providers.describeProject(project);
    const entry = PROVIDER_CATALOGUE[desc.config.provider];
    const hasApiKey = desc.keySource !== 'none' || !entry.requiresApiKey;

    let dimensions: number | null = null;
    if (hasApiKey) {
      try {
        dimensions = await this.providers.dimensionsFor(this.providers.forProject(project));
      } catch {
        dimensions = null;
      }
    }
    return { desc, entry, hasApiKey, dimensions, storedDimensions };
  }

  private disclosureFor(
    project: ProjectRow,
    m: Awaited<ReturnType<TenantEmbeddingService['describeAndMeasure']>>,
  ): ProviderDisclosure {
    const settings = this.providers.settings();
    const noKey = m.entry.requiresApiKey && m.desc.keySource === 'none';
    const statusMessage = noKey
      ? `No ${m.entry.name} API key configured. Set a per-project key or the platform ${m.entry.keyEnvVar}.`
      : null;
    const disclosure = buildDisclosure({
      scope: 'project',
      configSource: m.desc.source,
      config: m.desc.config,
      keySource: m.desc.keySource,
      fallback: m.desc.fallback,
      dimensions: m.dimensions,
      storedDimensions: m.storedDimensions,
      hostRegion: settings.hostRegion,
      endpointIsPlatformHost: m.desc.endpointIsPlatformHost,
      status: noKey ? 'no_api_key' : 'ok',
      statusMessage,
    });
    return { ...disclosure, ...codeBeside('statusMessageCode', embeddingStatusCode, statusMessage) };
  }

  /** Width of this project's vector column (from the catalog), cached for a few minutes. */
  private async storeDimensions(project: ProjectRow, pool?: Pool): Promise<number> {
    const cached = this.storeDimensionsCache.get(project.id);
    if (cached && Date.now() - cached.at < STORE_DIMENSIONS_TTL_MS) return cached.dims;

    const ownPool = !pool;
    const p = pool ?? this.projectPool(project);
    try {
      const result = await p.query<{ type: string }>(
        `SELECT format_type(atttypid, atttypmod) AS type
           FROM pg_attribute
          WHERE attrelid = 'kb_embeddings_store'::regclass AND attname = 'embedding'`,
      );
      const match = /vector\((\d+)\)/.exec(result.rows?.[0]?.type ?? '');
      const dims = match ? Number(match[1]) : DEFAULT_STORE_DIMENSIONS;
      this.storeDimensionsCache.set(project.id, { dims, at: Date.now() });
      return dims;
    } catch {
      return DEFAULT_STORE_DIMENSIONS;
    } finally {
      if (ownPool) await p.end();
    }
  }

  private async countVectors(pool: Pool): Promise<number> {
    const result = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM kb_embeddings_store`,
    );
    return parseInt(result.rows[0]?.count ?? '0', 10) || 0;
  }

  private reembedState(project: ProjectRow): ReembedState | null {
    const raw = project.embeddingReembedState;
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Partial<ReembedState>;
    if (typeof s.status !== 'string') return null;
    return s as ReembedState;
  }

  private async writeReembedState(projectId: string, state: ReembedState): Promise<ReembedState> {
    await this.prisma.project.update({
      where: { id: projectId },
      data: { embeddingReembedState: state as unknown as Prisma.InputJsonValue },
    });
    return state;
  }

  /**
   * Adds the platform's row-level security policy to the two embedding tables (idempotent, inert while
   * RLS is off). Returns true when the statement ran; a failure is logged and returns false so a caller
   * that is already handling another error is not masked.
   */
  async ensureEmbeddingPolicies(project: { id: string; dbName: string; dbUser: string }): Promise<boolean> {
    const adminPool = this.adminPoolForProjectDb(project.dbName);
    try {
      await adminPool.query(embeddingPolicySql(project.dbUser));
      return true;
    } catch (err: any) {
      this.logger.error(`Embedding policy repair failed for project ${project.id}: ${err.message}`);
      return false;
    } finally {
      try {
        await adminPool.end();
      } catch {
        // closing a pool that is already gone is not worth an error
      }
    }
  }

  /**
   * Connect to a project's database as the platform admin (superuser).
   * Required for CREATE EXTENSION and GRANTing to RLS roles.
   */
  private adminPoolForProjectDb(dbName: string): Pool {
    return new Pool({
      host: this.config.get<string>('database.host'),
      ssl: platformPgSsl(this.config.get<string>('database.host')),
      port: this.config.get<number>('database.port'),
      user: this.config.get<string>('database.user'),
      password: this.config.get<string>('database.password'),
      database: dbName,
      statement_timeout: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  private projectPool(project: {
    dbHost: string;
    dbPort: number;
    dbUser: string;
    dbPassword: string;
    dbName: string;
  }): Pool {
    return new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      statement_timeout: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  /**
   * Embed several texts in one request through the project's provider, via
   * the shared ProjectEmbeddingService (daily budget on the platform key,
   * provider errors mapped to HTTP errors, token count recorded).
   */
  private async generateEmbeddings(
    project: ProjectRow,
    resolved: ResolvedProvider,
    texts: string[],
    intent: EmbedIntent,
    targetDimensions: number | null,
  ): Promise<Array<{ vector: number[]; tokenCount: number }>> {
    const out = await this.projectEmbedding.embedForProject(project, texts, {
      intent,
      targetDimensions,
      resolved,
    });
    // Token usage is reported per request; attribute it evenly.
    return out.vectors.map((vector) => ({ vector, tokenCount: out.perItemTokens }));
  }

  private sha256(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
  }

  private loadBootstrapSql(): string {
    if (this.bootstrapSqlCache) return this.bootstrapSqlCache;
    const candidate = join(__dirname, 'sql', 'tenant-pgvector-bootstrap.sql');
    const sql = readFileSync(candidate, 'utf8');
    this.bootstrapSqlCache = sql;
    return sql;
  }

  private mapRow(row: any): TenantEmbeddingRecord {
    return {
      id: row.id,
      contentHash: row.content_hash,
      namespace: row.namespace,
      content: row.content,
      metadata: row.metadata,
      tokenCount: row.token_count,
      createdAt: row.created_at?.toISOString?.() ?? row.created_at,
    };
  }
}
