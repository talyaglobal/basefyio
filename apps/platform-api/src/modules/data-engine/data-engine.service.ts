import { BadRequestException, ConflictException, ForbiddenException, NotImplementedException, ServiceUnavailableException,
  NotFoundException, Injectable, Logger, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isMigrationWorkerProcess } from '../source-migration/worker/migration-worker-mode';
import { coded } from '../../common/errors/coded';

/** Vector setup of an entity in client mode: the caller sends its own vectors. */
export interface ClientVectorConfig {
  mode: 'client';
  dimensions: number;
  updatedAt: string;
}

/** Platform mode: the platform computes each record's vector from its text. */
export interface PlatformVectorConfig {
  mode: 'platform';
  /** Width of the vectors, from the model at the time the mode was set. */
  dimensions: number;
  /** Dot paths under the record's data the text is built from, in this order. */
  sourcePaths: string[];
  /** Model tag ("provider/model") the stored vectors are made with. */
  modelTag: string;
  updatedAt: string;
}

/** Vector setup of an entity, kept on EntityDefinition.vectorConfig. */
export type EntityVectorConfig = ClientVectorConfig | PlatformVectorConfig;

export function parseVectorConfig(raw: unknown): EntityVectorConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.dimensions !== 'number') return null;
  if (c.mode === 'client') {
    return { mode: 'client', dimensions: c.dimensions, updatedAt: String(c.updatedAt ?? '') };
  }
  if (
    c.mode === 'platform' &&
    Array.isArray(c.sourcePaths) &&
    c.sourcePaths.every((p) => typeof p === 'string') &&
    typeof c.modelTag === 'string'
  ) {
    return {
      mode: 'platform',
      dimensions: c.dimensions,
      sourcePaths: c.sourcePaths as string[],
      modelTag: c.modelTag,
      updatedAt: String(c.updatedAt ?? ''),
    };
  }
  return null;
}

/** Progress of an entity's platform re-embed, kept on EntityDefinition.vectorReembedState. */
export interface VectorReembedState {
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  done: number;
  total: number;
  failed: number;
  /** Model tag the run embeds with. */
  model: string;
  /** Width of that model's vectors. */
  dimensions: number | null;
  lastError: string | null;
  startedAt?: string;
  updatedAt: string;
  finishedAt?: string;
}

/** A QUEUED/RUNNING state older than this belongs to a worker that died. */
export const VECTOR_REEMBED_STALE_MS = 10 * 60 * 1000;

export function parseReembedState(raw: unknown): VectorReembedState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Partial<VectorReembedState>;
  if (typeof s.status !== 'string' || typeof s.updatedAt !== 'string') return null;
  return {
    status: s.status,
    done: Number(s.done ?? 0),
    total: Number(s.total ?? 0),
    failed: Number(s.failed ?? 0),
    model: String(s.model ?? ''),
    dimensions: typeof s.dimensions === 'number' ? s.dimensions : null,
    lastError: typeof s.lastError === 'string' ? s.lastError : null,
    ...(s.startedAt ? { startedAt: s.startedAt } : {}),
    updatedAt: s.updatedAt,
    ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
  };
}

/** A run that is queued or running and not stale. */
export function reembedActive(state: VectorReembedState | null, now = Date.now()): boolean {
  return (
    !!state &&
    (state.status === 'QUEUED' || state.status === 'RUNNING') &&
    now - Date.parse(state.updatedAt) < VECTOR_REEMBED_STALE_MS
  );
}

/**
 * A field definition the schema compiler can read, or a 400 that names the missing part
 * (`fields[0].validationRules is required ...`) instead of a TypeError from inside the compiler.
 */
/** Rule types a field's validationRules may carry; anything else used to be stored and never applied. */
const RULE_TYPES = new Set([
  'required',
  'minLength',
  'maxLength',
  'regex',
  'email',
  'phone',
  'minValue',
  'maxValue',
  'lookupExists',
  'customExpression',
]);
const RULE_SHAPE = 'expected { "type": "maxLength", "config": { "value": 5 } }';

/**
 * Checks one validation rule and brings it to the stored shape `{ id, type, config }` (#447).
 * A rule written as `{ ruleType, value }` or `{ type, params: { value } }` used to be saved
 * and never enforced, or to fail with an internal error; both short forms are now accepted
 * and anything the engine would not apply is a 400 that says why.
 */
export function normalizeValidationRule(rule: unknown, at: string): void {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new BadRequestException(`${at} must be an object, ${RULE_SHAPE}`);
  }
  const r = rule as Record<string, unknown>;
  if (r.type === undefined && typeof r.ruleType === 'string') r.type = r.ruleType;
  delete r.ruleType;
  if (typeof r.type !== 'string' || !RULE_TYPES.has(r.type)) {
    throw new BadRequestException(
      `${at}.type must be one of ${[...RULE_TYPES].join(', ')} (got ${JSON.stringify(r.type ?? null)}); ${RULE_SHAPE}`,
    );
  }
  if (r.config === undefined) {
    const params = r.params && typeof r.params === 'object' && !Array.isArray(r.params) ? r.params : null;
    const config: Record<string, unknown> = { ...(params ?? {}) };
    for (const k of ['value', 'pattern', 'expression']) {
      if (r[k] !== undefined && config[k] === undefined) config[k] = r[k];
    }
    r.config = config;
  }
  for (const k of ['params', 'value', 'pattern', 'expression']) delete r[k];
  if (!r.config || typeof r.config !== 'object' || Array.isArray(r.config)) {
    throw new BadRequestException(`${at}.config must be an object; ${RULE_SHAPE}`);
  }
  const config = r.config as Record<string, unknown>;
  if (r.id === undefined) r.id = `vr_${r.type}`;
  if (typeof r.id !== 'string') throw new BadRequestException(`${at}.id must be a string`);
  switch (r.type) {
    case 'minLength':
    case 'maxLength':
      if (!Number.isInteger(config.value) || (config.value as number) < 0) {
        throw new BadRequestException(`${at}.config.value must be a whole number of characters, 0 or more; ${RULE_SHAPE}`);
      }
      break;
    case 'minValue':
    case 'maxValue':
      if (typeof config.value !== 'number' || !Number.isFinite(config.value)) {
        throw new BadRequestException(`${at}.config.value must be a number`);
      }
      break;
    case 'regex':
      if (typeof config.pattern !== 'string') {
        throw new BadRequestException(`${at}.config.pattern must be a string (a regular expression)`);
      }
      try {
        new RegExp(config.pattern, 'u');
      } catch {
        throw new BadRequestException(`${at}.config.pattern is not a valid regular expression`);
      }
      break;
  }
}

export function assertFieldDefinitions(fields: unknown[], path = 'fields'): void {
  fields.forEach((f, i) => {
    const at = `${path}[${i}]`;
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      throw new BadRequestException(`${at} must be an object (a field definition)`);
    }
    const field = f as Record<string, unknown>;
    if (typeof field.name !== 'string' || !field.name.trim()) {
      throw new BadRequestException(`${at}.name is required (a non-empty string)`);
    }
    if (!Array.isArray(field.validationRules)) {
      throw new BadRequestException(`${at}.validationRules is required (an array; use [] for none)`);
    }
    field.validationRules.forEach((r, j) => normalizeValidationRule(r, `${at}.validationRules[${j}]`));
    if (field.children !== undefined) {
      if (!Array.isArray(field.children)) throw new BadRequestException(`${at}.children must be an array`);
      assertFieldDefinitions(field.children, `${at}.children`);
    }
    if (field.itemSchema !== undefined) assertFieldDefinitions([field.itemSchema], `${at}.itemSchema`);
  });
}

/**
 * User schemas cannot define top-level fields starting with `_`: the prefix belongs to the document
 * envelope (`_id`, `_version`, ...), and documents may not carry such keys either. Refused with 422.
 */
export function assertNoSystemFieldNames(fields: unknown[], path = 'fields'): void {
  (fields as Array<{ name: string }>).forEach((f, i) => {
    if (f.name.startsWith('_')) {
      throw new UnprocessableEntityException(
        `${path}[${i}].name may not start with "_": fields starting with "_" are reserved for the system`,
      );
    }
  });
}

/** Longest entity name a rename accepts. */
export const MAX_ENTITY_NAME_LENGTH = 100;

/** Most documents (soft-deleted ones included) an entity may hold for a rename to run in one request. */
export const MAX_RENAME_DOCUMENTS = 100_000;

/** Most top-level fields an entity can grow to by adding them. */
const MAX_ENTITY_FIELDS = 500;

/** Whether a field definition, or anything nested in it, demands a value. */
function demandsValue(field: any): boolean {
  return (
    field?.required === true ||
    (Array.isArray(field?.validationRules) && field.validationRules.some((r: any) => r?.type === 'required')) ||
    (Array.isArray(field?.children) && field.children.some(demandsValue)) ||
    (!!field?.itemSchema && demandsValue(field.itemSchema))
  );
}

/**
 * Data Engine service — the NestJS-injectable wrapper around the
 * @basefyio/data-engine package. Configured from env vars.
 *
 * This service does NOT import any vendor SDK directly.
 * All document access goes through the DataEngine abstraction.
 */
@Injectable()
export class DataEngineService implements OnModuleInit {
  private readonly logger = new Logger(DataEngineService.name);
  private engine: import('@basefyio/data-engine').DataEngine | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private initAttempts = 0;
  private readonly MAX_RETRY_ATTEMPTS = 10;
  private readonly RETRY_INTERVAL_MS = 15_000;

  async onModuleInit() {
    // Nothing on the migration worker's path uses the data engine; it is not started there.
    if (isMigrationWorkerProcess()) return;
    await this.tryInit();
  }

  private async tryInitWithProvider(provider: string): Promise<boolean> {
    const { createDataEngine } = await import('@basefyio/data-engine');

    let connectionString: string;
    if (provider === 'postgres') {
      const dbUrl = process.env.DATABASE_URL;
      if (dbUrl) {
        connectionString = dbUrl;
      } else {
        const db = this.config.get<Record<string, string>>('database') || {};
        connectionString = `postgresql://${db.user || 'kolaybase'}:${db.password || ''}@${db.host || 'localhost'}:${db.port || '5432'}/${db.name || 'kolaybase'}`;
      }
    } else {
      connectionString = this.config.get<string>('dataEngine.connectionString') || '';
    }

    this.engine = await createDataEngine({
      provider: provider as 'nosql' | 'postgres' | 'couchdb' | 'mongodb',
      connectionString,
      username: this.config.get<string>('dataEngine.username') || '',
      password: this.config.get<string>('dataEngine.password') || '',
      container: this.config.get<string>('dataEngine.container') || 'basefyio-apps',
      namespace: this.config.get<string>('dataEngine.namespace') || 'projects',
      maxDocumentKb: this.config.get<number>('dataEngine.maxDocumentKb') || 1024,
      maxNestingDepth: this.config.get<number>('dataEngine.maxNestingDepth') || 8,
      maxArrayItems: this.config.get<number>('dataEngine.maxArrayItems') || 1000,
      vector: {
        maxScan: this.config.get<number>('dataEngine.vectorMaxScan') || 10_000,
        timeoutMs: this.config.get<number>('dataEngine.vectorTimeoutMs') || 5_000,
      },
    });
    this.logger.log(`Data Engine initialized (provider: ${provider})`);
    return true;
  }

  private async tryInit() {
    const configuredProvider = this.config.get<string>('dataEngine.provider') || 'postgres';
    if (configuredProvider === 'disabled') {
      this.logger.log('Data Engine is disabled (DATA_ENGINE_PROVIDER=disabled)');
      return;
    }

    try {
      await this.tryInitWithProvider(configuredProvider);
      this.initAttempts = 0;
    } catch (err: any) {
      // If a document-store provider fails (missing SDK module, connection
      // refused, etc.), automatically fall back to the postgres provider.
      if (
        configuredProvider === 'nosql' ||
        configuredProvider === 'couchdb' ||
        configuredProvider === 'mongodb'
      ) {
        this.logger.warn(`Provider "${configuredProvider}" failed: ${err.message}. Falling back to postgres provider.`);
        try {
          await this.tryInitWithProvider('postgres');
          this.initAttempts = 0;
          return;
        } catch (fallbackErr: any) {
          this.logger.error(`Postgres fallback also failed: ${fallbackErr.message}`);
        }
      }

      this.initAttempts++;
      this.logger.error(`Data Engine init failed (attempt ${this.initAttempts}): ${err.message}`);
      if (this.initAttempts < this.MAX_RETRY_ATTEMPTS) {
        this.logger.log(`Retrying Data Engine init in ${this.RETRY_INTERVAL_MS / 1000}s...`);
        this.retryTimer = setTimeout(() => this.tryInit(), this.RETRY_INTERVAL_MS);
      } else {
        this.logger.warn(`Data Engine gave up after ${this.MAX_RETRY_ATTEMPTS} attempts. Use the health endpoint to check status.`);
      }
    }
  }

  /** Returns the engine instance or null if disabled/failed. */
  getEngine(): import('@basefyio/data-engine').DataEngine | null {
    return this.engine;
  }

  /** Returns true if the data engine is available. */
  isAvailable(): boolean {
    return this.engine !== null;
  }

  /** Health check — returns true if backing store is reachable. */
  async ping(): Promise<boolean> {
    if (!this.engine) return false;
    try {
      return await this.engine.ping();
    } catch {
      return false;
    }
  }

  /**
   * Provision data plane for a project.
   * Called by the provisioning queue processor.
   */
  async provisionTenant(projectId: string, tier?: 'shared' | 'dedicated-scope'): Promise<void> {
    if (!this.engine) {
      throw new Error('Data Engine not available');
    }

    await this.prisma.dataPlaneProvisioning.upsert({
      where: { projectId },
      create: { projectId, status: 'PROVISIONING', provider: this.config.get('dataEngine.provider') || 'postgres', tier: tier || 'shared' },
      update: { status: 'PROVISIONING', updatedAt: new Date() },
    });

    try {
      const result = await this.engine.provisionTenant(projectId, tier);
      await this.prisma.dataPlaneProvisioning.update({
        where: { projectId },
        data: {
          status: 'READY',
          namespace: result.namespace,
          provisionedAt: new Date(result.provisionedAt),
        },
      });
      this.logger.log(`Data plane provisioned for project ${projectId}`);
    } catch (err: any) {
      await this.prisma.dataPlaneProvisioning.update({
        where: { projectId },
        data: {
          status: 'FAILED',
          lastError: err.message?.slice(0, 2000),
          retryCount: { increment: 1 },
        },
      });
      throw err;
    }
  }

  /**
   * Deprovision data plane for a project.
   */
  async deprovisionTenant(projectId: string): Promise<void> {
    if (!this.engine) return;

    await this.prisma.dataPlaneProvisioning.updateMany({
      where: { projectId, status: { not: 'DELETED' } },
      data: { status: 'DELETING' },
    });

    try {
      await this.engine.deprovisionTenant(projectId);
      await this.prisma.dataPlaneProvisioning.updateMany({
        where: { projectId },
        data: { status: 'DELETED' },
      });
      this.logger.log(`Data plane deprovisioned for project ${projectId}`);
    } catch (err: any) {
      this.logger.error(`Deprovision failed for ${projectId}: ${err.message}`);
      await this.prisma.dataPlaneProvisioning.updateMany({
        where: { projectId },
        data: { status: 'FAILED', lastError: err.message?.slice(0, 2000) },
      });
    }
  }

  private provisionedProjects = new Set<string>();

  /**
   * Ensure the data_engine schema and records table exist for a project.
   * Called lazily on first access — idempotent.
   */
  private async ensureProvisioned(projectId: string): Promise<void> {
    if (this.provisionedProjects.has(projectId)) return;
    if (!this.engine) return;
    try {
      await this.engine.provisionTenant(projectId);
      this.provisionedProjects.add(projectId);
    } catch (err: any) {
      this.logger.warn(`Auto-provision for ${projectId}: ${err.message}`);
    }
  }

  /**
   * Resolve an entity's physical collection and return an EntityCollection handle.
   */
  async getEntityCollection(projectId: string, entityName: string) {
    if (!this.engine) {
      throw new Error('Data Engine not available');
    }

    // Ensure schema/table exist (idempotent, cached after first success)
    await this.ensureProvisioned(projectId);

    // Verify entity exists in metadata
    const entity = await this.prisma.entityDefinition.findUnique({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
    });
    if (!entity) {
      const { EntityNotFoundError } = await import('@basefyio/data-engine');
      throw new EntityNotFoundError(entityName);
    }

    return this.engine.collection(projectId, entityName);
  }

  /**
   * Get entity definition metadata.
   */
  async getEntityDefinition(projectId: string, entityName: string) {
    return this.prisma.entityDefinition.findUnique({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
    });
  }

  /** The entity's vector setup, or null when it stores no vectors. */
  async getVectorConfig(projectId: string, entityName: string): Promise<EntityVectorConfig | null> {
    const def = await this.prisma.entityDefinition.findUnique({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
      select: { vectorConfig: true },
    });
    return parseVectorConfig(def?.vectorConfig);
  }

  /** Store (or clear, with null) the entity's vector setup. */
  async setVectorConfig(
    projectId: string,
    entityName: string,
    config: EntityVectorConfig | null,
  ): Promise<void> {
    await this.prisma.entityDefinition.update({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
      data: { vectorConfig: config === null ? Prisma.DbNull : (config as unknown as Prisma.InputJsonValue) },
    });
  }

  /** The entity's vector setup and re-embed progress in one read. */
  async getVectorSetup(
    projectId: string,
    entityName: string,
  ): Promise<{ config: EntityVectorConfig | null; reembed: VectorReembedState | null }> {
    const def = await this.prisma.entityDefinition.findUnique({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
      select: { vectorConfig: true, vectorReembedState: true },
    });
    return { config: parseVectorConfig(def?.vectorConfig), reembed: parseReembedState(def?.vectorReembedState) };
  }

  /** Store (or clear, with null) the entity's platform re-embed progress. */
  async setVectorReembedState(
    projectId: string,
    entityName: string,
    state: VectorReembedState | null,
  ): Promise<void> {
    await this.prisma.entityDefinition.update({
      where: { projectId_logicalName: { projectId, logicalName: entityName } },
      data: {
        vectorReembedState: state === null ? Prisma.DbNull : (state as unknown as Prisma.InputJsonValue),
      },
    });
  }

  /**
   * List all entity definitions for a project.
   */
  async listEntities(projectId: string) {
    return this.prisma.entityDefinition.findMany({
      where: { projectId },
      orderBy: { logicalName: 'asc' },
    });
  }

  /**
   * Register a new entity definition.
   */
  /**
   * Removes an entity definition (its schema versions go with it). Refused with 409 while the entity
   * still holds documents, soft-deleted ones included: deleting the definition would orphan them.
   */
  async deleteEntityDefinition(projectId: string, entityName: string, countDocuments: () => Promise<number>) {
    const def = await this.getEntityDefinition(projectId, entityName);
    if (!def) throw new NotFoundException(coded('ENTITY_NOT_FOUND', `Entity "${entityName}" not found`, { entity: entityName }));
    const documents = await countDocuments();
    if (documents > 0) {
      throw new ConflictException(
        coded('ENTITY_HAS_DOCUMENTS', `Entity "${entityName}" still holds ${documents} document(s). Purge them first (DELETE data/:entity/:id?purge=true; list them with GET data/:entity?includeSoftDeleted=true), or delete the entity with ?purgeDeleted=true to remove its soft-deleted documents with it.`, { entity: entityName, documents }),
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.entityDefinition.delete({ where: { id: def.id } });
      await tx.dataEngineOutbox.create({
        data: { type: 'entity.deleted', projectId, entity: entityName, schemaVersion: 1 },
      });
    });
  }

  /** Changes an entity's display name and/or description; 404 when the entity does not exist. */
  async updateEntityDefinition(
    projectId: string,
    entityName: string,
    patch: { displayName?: string; description?: string | null },
  ) {
    const def = await this.getEntityDefinition(projectId, entityName);
    if (!def) throw new NotFoundException(coded('ENTITY_NOT_FOUND', `Entity "${entityName}" not found`, { entity: entityName }));
    return this.prisma.entityDefinition.update({ where: { id: def.id }, data: patch });
  }

  /** 403 unless `DATA_ENGINE_ENTITY_RENAME=on`; nothing is read or written before this check. */
  assertEntityRenameEnabled(): void {
    if (this.config.get<boolean>('dataEngine.entityRename') !== true) {
      throw new ForbiddenException(coded('ENTITY_RENAME_NOT_ENABLED', 'Entity rename is not enabled for this installation yet.'));
    }
  }

  /**
   * Renames an entity: its logical name (the API path) changes, its documents, vectors, fields and
   * schema versions stay. Documents are keyed by the entity name in the store, so the order is:
   *   1. every check that can refuse (404, 409 duplicate, 409 re-embed running, 409 leftover documents
   *      under the new name, 422 too many documents) runs before anything is written;
   *   2. the store moves the documents to the new name (one statement on Postgres and Couchbase,
   *      idempotent batches on MongoDB and CouchDB);
   *   3. the definition, its outbox event and the physical name change in one transaction;
   *   4. a second move sweeps up documents written under the old name while step 2 and 3 ran.
   * A failure in step 2 or 3 moves the documents back and leaves the entity under its old name.
   */
  async renameEntityDefinition(projectId: string, entityName: string, rawNewName: unknown) {
    this.assertEntityRenameEnabled();
    if (typeof rawNewName !== 'string' || !rawNewName.trim()) {
      throw new BadRequestException('name is required (the new logical name of the entity)');
    }
    const newName = rawNewName.trim();
    if (newName.length > MAX_ENTITY_NAME_LENGTH) {
      throw new BadRequestException(coded('ENTITY_NAME_TOO_LONG', `The entity name must be at most ${MAX_ENTITY_NAME_LENGTH} characters`, { max: MAX_ENTITY_NAME_LENGTH }));
    }
    if (!this.engine) {
      throw new ServiceUnavailableException(
        coded('DATA_ENGINE_STARTING', 'Data Engine is temporarily unavailable. The backing store may still be starting up — please try again in a moment.'),
      );
    }
    const engine = this.engine;
    if (typeof engine.renameEntity !== 'function') {
      throw new NotImplementedException(coded('ENTITY_RENAME_NOT_SUPPORTED', 'This data engine provider cannot rename an entity'));
    }
    const def = await this.getEntityDefinition(projectId, entityName);
    if (!def) throw new NotFoundException(coded('ENTITY_NOT_FOUND', `Entity "${entityName}" not found`, { entity: entityName }));
    if (newName === entityName) return def;
    if (await this.getEntityDefinition(projectId, newName)) {
      throw new ConflictException(coded('ENTITY_NAME_TAKEN', `An entity named "${newName}" already exists in this project`, { name: newName }));
    }
    if (reembedActive(parseReembedState(def.vectorReembedState))) {
      throw new ConflictException(
        coded('ENTITY_REEMBED_RUNNING', `A vector re-embed of "${entityName}" is running. Rename the entity when it has finished.`, { entity: entityName }),
      );
    }
    await this.ensureProvisioned(projectId);
    const scope = (entity: string) => engine.collection(projectId, entity).query({ entity, limit: 1, includeSoftDeleted: true });
    const [target, source] = await Promise.all([scope(newName), scope(entityName)]);
    if (target.total > 0) {
      throw new ConflictException(
        coded('ENTITY_RENAME_LEFTOVERS', `The store still holds ${target.total} document(s) under the name "${newName}" (left by an earlier interrupted rename). Pick another name.`, { documents: target.total, name: newName }),
      );
    }
    if (source.total > MAX_RENAME_DOCUMENTS) {
      throw new UnprocessableEntityException(
        coded('ENTITY_RENAME_TOO_LARGE', `Entity "${entityName}" holds ${source.total} documents; a rename moves at most ${MAX_RENAME_DOCUMENTS} in one step. Create a new entity and copy the documents with the bulk insert.`, { entity: entityName, documents: source.total, max: MAX_RENAME_DOCUMENTS }),
      );
    }

    const { sanitizeEntityName } = await import('@basefyio/data-engine');
    const moveBack = async () => {
      try {
        await engine.renameEntity!(projectId, newName, entityName);
      } catch (undoErr: any) {
        this.logger.error(
          `Rename ${entityName} -> ${newName} (project ${projectId}) failed and could not be undone: ${undoErr?.message}. ` +
            `Documents may sit under "${newName}"; repeating the rename finishes the move.`,
        );
      }
    };

    try {
      await engine.renameEntity(projectId, entityName, newName);
    } catch (err) {
      await moveBack();
      throw err;
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // Only the row that was read, so two renames of one entity cannot both win.
        const { count } = await tx.entityDefinition.updateMany({
          where: { id: def.id, logicalName: entityName },
          data: { logicalName: newName, physicalCollection: sanitizeEntityName(newName) },
        });
        if (count !== 1) throw new ConflictException(coded('ENTITY_RENAME_CONFLICT', 'The entity changed while it was being renamed. Try again.'));
        await tx.dataEngineOutbox.create({
          data: {
            type: 'entity.renamed',
            projectId,
            entity: newName,
            schemaVersion: def.schemaVersion,
            payload: { from: entityName, to: newName },
          },
        });
      });
    } catch (err: any) {
      await moveBack();
      if (err?.code === 'P2002') {
        throw new ConflictException(coded('ENTITY_NAME_TAKEN', `An entity named "${newName}" already exists in this project`, { name: newName }));
      }
      throw err;
    }

    // Documents written under the old name while the rename ran. Best effort: the entity is renamed either way.
    await engine.renameEntity(projectId, entityName, newName).catch((err: any) => {
      this.logger.warn(`Sweep after renaming ${entityName} -> ${newName} (project ${projectId}) failed: ${err?.message}`);
    });
    return this.getEntityDefinition(projectId, newName);
  }

  /**
   * Adds optional fields to an entity and records the next schema version. Existing fields are never
   * changed or removed, and a new field cannot be required: the documents already stored lack it.
   */
  async addEntityFields(projectId: string, entityName: string, added: unknown, userId?: string) {
    const def = await this.getEntityDefinition(projectId, entityName);
    if (!def) throw new NotFoundException(coded('ENTITY_NOT_FOUND', `Entity "${entityName}" not found`, { entity: entityName }));
    if (!Array.isArray(added) || added.length === 0) {
      throw new BadRequestException('"fields" must be a non-empty array of field definitions');
    }
    assertFieldDefinitions(added);
    assertNoSystemFieldNames(added);
    const current = (Array.isArray(def.fields) ? def.fields : []) as Array<{ name: string }>;
    const names = new Set(current.map((f) => f.name));
    (added as Array<{ name: string }>).forEach((f, i) => {
      if (names.has(f.name)) throw new ConflictException(coded('ENTITY_FIELD_EXISTS', `Field "${f.name}" already exists`, { field: f.name }));
      if (demandsValue(f)) {
        throw new BadRequestException(`fields[${i}] cannot be required: the documents already stored do not have it`);
      }
      names.add(f.name);
    });
    const fields = [...current, ...added];
    if (fields.length > MAX_ENTITY_FIELDS) {
      throw new BadRequestException(coded('ENTITY_FIELD_LIMIT', `An entity holds at most ${MAX_ENTITY_FIELDS} fields`, { max: MAX_ENTITY_FIELDS }));
    }
    const { compileFieldsToJsonSchema } = await import('@basefyio/data-engine');
    let snapshot: unknown;
    try {
      snapshot = compileFieldsToJsonSchema(fields as any);
    } catch (err: any) {
      throw new BadRequestException(coded('ENTITY_FIELDS_INVALID', `Invalid fields: ${err?.message ?? 'could not be compiled'}`, { reason: err?.message ?? 'could not be compiled' }));
    }
    const version = def.schemaVersion + 1;
    await this.prisma.$transaction(async (tx) => {
      // Only from the version that was read, so two callers cannot overwrite each other's fields.
      const { count } = await tx.entityDefinition.updateMany({
        where: { id: def.id, schemaVersion: def.schemaVersion },
        data: { fields: fields as any, schemaVersion: version },
      });
      if (count !== 1) throw new ConflictException(coded('ENTITY_FIELDS_CONFLICT', 'The entity changed while adding the fields. Try again.'));
      await tx.entitySchemaVersion.create({
        data: { entityDefinitionId: def.id, version, snapshot: snapshot as any, createdBy: userId ?? 'system' },
      });
      await tx.dataEngineOutbox.create({
        data: { type: 'entity.updated', projectId, entity: entityName, schemaVersion: version },
      });
    });
    return this.getEntityDefinition(projectId, entityName);
  }

  async createEntityDefinition(
    projectId: string,
    data: {
      logicalName: string;
      displayName: string;
      fields: unknown[];
      rules?: unknown[];
      description?: string;
      generatedByAI?: boolean;
      aiPrompt?: string;
      aiReasoning?: unknown;
      confidenceScore?: number;
      sourceWorkbook?: string;
      sourceSheet?: string;
    },
  ) {
    const { sanitizeEntityName, compileFieldsToJsonSchema } = await import('@basefyio/data-engine');
    const fields = data.fields ?? [];
    if (!Array.isArray(fields)) throw new BadRequestException('fields must be an array');
    assertFieldDefinitions(fields);
    assertNoSystemFieldNames(fields);
    const physicalName = sanitizeEntityName(data.logicalName);
    // Compiled before anything is written (#173): a malformed field list used to
    // fail after the entity row existed, answering 500 with the entity created.
    let snapshot: unknown;
    try {
      snapshot = compileFieldsToJsonSchema(fields as any);
    } catch (err: any) {
      throw new BadRequestException(coded('ENTITY_FIELDS_INVALID', `Invalid fields: ${err?.message ?? 'could not be compiled'}`, { reason: err?.message ?? 'could not be compiled' }));
    }

    let entity;
    try {
      entity = await this.prisma.$transaction(async (tx) => {
        const created = await tx.entityDefinition.create({
          data: {
            projectId,
            logicalName: data.logicalName,
            displayName: data.displayName,
            physicalCollection: physicalName,
            storageStrategy: 'shared-records',
            provider: this.config.get('dataEngine.provider') || 'postgres',
            fields: fields as any,
            rules: (data.rules ?? []) as any,
            description: data.description,
            generatedByAI: data.generatedByAI ?? false,
            aiPrompt: data.aiPrompt,
            aiReasoning: data.aiReasoning as any,
            confidenceScore: data.confidenceScore,
            sourceWorkbook: data.sourceWorkbook,
            sourceSheet: data.sourceSheet,
          },
        });
        await tx.entitySchemaVersion.create({
          data: { entityDefinitionId: created.id, version: 1, snapshot: snapshot as any, createdBy: 'system' },
        });
        await tx.dataEngineOutbox.create({
          data: { type: 'entity.created', projectId, entity: data.logicalName, schemaVersion: 1 },
        });
        return created;
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException(coded('ENTITY_NAME_TAKEN', `An entity named "${data.logicalName}" already exists in this project`, { name: data.logicalName }));
      }
      throw err;
    }

    return entity;
  }
}
