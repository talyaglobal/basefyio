import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
  HttpCode,
  HttpStatus,
  HttpException,
  Headers,
  Res,
  NotImplementedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  parseBulkDocuments,
  parseBulkIds,
  parseFieldsParam,
  parseFilterParam,
  parsePagingParams,
  parseSortParam,
  projectDocument,
} from './data-query-params';
import { enforcesRules, validateDocument } from './document-validation';
import { DataEngineService } from './data-engine.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { ProjectMemberGuard } from '../../common/guards/project-member.guard';
import { AnonKeyAllowed, ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';
import { DataVectorEmbedderService } from './data-vector-embedder.service';
import { coded } from '../../common/errors/coded';

/**
 * The data engine.
  *
  * Entity creation is DDL, and every data route can trigger provisioning as a
  * side effect. The engine client runs as owner with no role switch, so none of
  * it is policy-governed.
 */
/**
 * Engine errors carry their own status (404 not found, 409 version conflict,
 * 422 validation, 413 too large, 400 bad query): answer with it and the
 * engine's message instead of a 500 (#173). A driver error inside a query is a
 * bad filter, answered 400 without the driver's internals.
 */
export function toHttpError(err: any, context: 'query' | 'write' = 'write'): unknown {
  if (err instanceof HttpException) return err;
  const status = typeof err?.statusCode === 'number' ? err.statusCode : undefined;
  if (status && status >= 400 && status < 600 && typeof err?.code === 'string') {
    return new HttpException({ statusCode: status, code: err.code, message: err.message }, status);
  }
  if (context === 'query') {
    return new BadRequestException(coded('DOCUMENT_FILTER_FAILED', 'The filter could not be run. Check its operators and values.'));
  }
  return err;
}

/** `If-Match: 3`, `"3"` or `W/"3"` as a version number; undefined when absent, 400 when malformed. */
export function parseIfMatch(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '' || raw === '*') return undefined;
  const m = /^(?:W\/)?"?(\d+)"?$/.exec(raw.trim());
  if (!m) throw new BadRequestException('If-Match must be a document version, e.g. If-Match: "3"');
  return Number(m[1]);
}

function setEtag(res: Response, doc: unknown): void {
  const v = (doc as { _version?: unknown } | null)?._version;
  if (typeof v === 'number') res.setHeader('ETag', `"${v}"`);
}

@Controller('v1/projects/:projectId')
// A dashboard session must belong to the project's team; a key is bound to its project.
@UseGuards(JwtOrApiKeyGuard, ProjectMemberGuard)
@ServiceKeyOnly()
export class DataEngineController {
  constructor(
    private readonly dataEngine: DataEngineService,
    private readonly vectorJobs: DataVectorEmbedderService,
  ) {}

  // ── Entity Management ────────────────────────────────

  @Get('entities')
  async listEntities(
    @Param('projectId') projectId: string,
    @Query('withCounts') withCounts?: string,
  ) {
    const defs = await this.dataEngine.listEntities(projectId);
    if (withCounts !== 'true' || !this.dataEngine.isAvailable()) return defs;
    // Document counts for the Data sidebar (#176). Each is bounded; a count that
    // fails or is slow is null and never fails the list.
    return Promise.all(
      defs.map(async (d) => ({ ...d, documentCount: await this.countOrNull(projectId, d.logicalName) })),
    );
  }

  private async countOrNull(projectId: string, entity: string): Promise<number | null> {
    try {
      const col = await this.dataEngine.getEntityCollection(projectId, entity);
      return await Promise.race([
        col.count(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000).unref?.()),
      ]);
    } catch {
      return null;
    }
  }

  @PlanGate('db_write')
  @Post('entities')
  async createEntity(
    @Param('projectId') projectId: string,
    @Body() body: {
      logicalName: string;
      displayName: string;
      fields: unknown[];
      rules?: unknown[];
      description?: string;
      generatedByAI?: boolean;
      aiPrompt?: string;
    },
    @CurrentUser() user?: JwtPayload,
  ) {
    if (!body.logicalName?.trim()) {
      throw new BadRequestException('logicalName is required');
    }
    if (!body.displayName?.trim()) {
      throw new BadRequestException('displayName is required');
    }
    return this.dataEngine.createEntityDefinition(projectId, body);
  }

  @Get('entities/:entity')
  async getEntity(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
  ) {
    const def = await this.dataEngine.getEntityDefinition(projectId, entity);
    if (!def) throw new NotFoundException(coded('ENTITY_NOT_FOUND', `Entity "${entity}" not found`, { entity }));
    return def;
  }

  /**
   * Change an entity's display name or description. The logical name (the API path) and the field
   * list stay as they are here; the logical name changes through `POST entities/:entity/rename`.
   */
  @PlanGate('db_write')
  @Patch('entities/:entity')
  async updateEntity(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: { displayName?: unknown; description?: unknown; [k: string]: unknown },
  ) {
    const allowed = new Set(['displayName', 'description']);
    const unknownKeys = Object.keys(body ?? {}).filter((k) => !allowed.has(k));
    if (unknownKeys.length) {
      throw new BadRequestException(
        `Only displayName and description can be changed (got: ${unknownKeys.join(', ')}). ` +
          'To rename an entity, POST { "name": "<new name>" } to entities/:entity/rename.',
      );
    }
    const patch: { displayName?: string; description?: string | null } = {};
    if (body.displayName !== undefined) {
      if (typeof body.displayName !== 'string' || !body.displayName.trim() || body.displayName.length > 200) {
        throw new BadRequestException('displayName must be a non-empty string of at most 200 characters');
      }
      patch.displayName = body.displayName.trim();
    }
    if (body.description !== undefined) {
      if (body.description !== null && (typeof body.description !== 'string' || body.description.length > 2000)) {
        throw new BadRequestException('description must be a string of at most 2000 characters, or null');
      }
      patch.description = body.description === null ? null : (body.description as string);
    }
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('Send displayName and/or description');
    }
    return this.dataEngine.updateEntityDefinition(projectId, entity, patch);
  }

  /**
   * Rename an entity: `{ "name": "<new logical name>" }`. The documents, vectors and fields move with it; the
   * API path changes to `data/<new name>`, so callers using the old name get 404 afterwards. 409 when the
   * name is taken, a vector re-embed is running or the store holds leftover documents under the new name.
   * 403 unless `DATA_ENGINE_ENTITY_RENAME=on` (off by default: not atomic on MongoDB and CouchDB).
   */
  @PlanGate('db_write')
  @Post('entities/:entity/rename')
  @HttpCode(HttpStatus.OK)
  async renameEntity(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: { name?: unknown },
  ) {
    this.dataEngine.assertEntityRenameEnabled();
    this.assertEngineAvailable();
    try {
      return await this.dataEngine.renameEntityDefinition(projectId, entity, body?.name);
    } catch (err) {
      throw toHttpError(err);
    }
  }

  /** Add optional fields: `{ "fields": [ ... ] }`. Existing fields stay as they are. */
  @PlanGate('db_write')
  @Post('entities/:entity/fields')
  async addEntityFields(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: { fields?: unknown },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.dataEngine.addEntityFields(projectId, entity, body?.fields, user?.sub);
  }

  /**
   * Delete an empty entity (409 while it holds documents, soft-deleted ones included).
   * `?purgeDeleted=true` first removes the entity's soft-deleted documents for good, so an entity that
   * only holds deleted documents can go; it never touches a live document (409 stays when one exists).
   */
  @PlanGate('db_write')
  @Delete('entities/:entity')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteEntity(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Query('purgeDeleted') purgeDeletedRaw?: string,
  ) {
    this.assertEngineAvailable();
    if (purgeDeletedRaw !== undefined && purgeDeletedRaw !== 'true' && purgeDeletedRaw !== 'false') {
      throw new BadRequestException('purgeDeleted must be "true" or "false"');
    }
    const col = await this.collection(projectId, entity);
    if (purgeDeletedRaw === 'true') {
      if (typeof col.purge !== 'function') {
        throw new NotImplementedException(coded('DOCUMENT_PURGE_NOT_SUPPORTED', 'This data engine provider cannot purge documents'));
      }
      // Live documents are never purged here; the 409 below names them.
      if ((await col.count()) === 0) {
        try {
          // Each pass removes what it read, so the next read starts from the top again.
          for (let pass = 0; pass < 200; pass++) {
            const page = await col.query({ entity, limit: 500, includeSoftDeleted: true });
            const docs: any[] = Array.isArray(page?.data) ? page.data : [];
            if (docs.length === 0) break;
            for (const doc of docs) await col.purge(String(doc._id));
          }
        } catch (err) {
          throw toHttpError(err);
        }
      }
    }
    await this.dataEngine.deleteEntityDefinition(projectId, entity, async () => {
      const page = await col.query({ entity, limit: 1, includeSoftDeleted: true });
      return page.total;
    });
  }

  // ── Document CRUD ────────────────────────────────────

  /**
   * Insert up to 500 documents in one request: `{ "documents": [ ... ] }`. Every document is validated
   * before the first is written, so a bad one (named by its index) rejects the whole batch with 400.
   * If a write fails midway the answer is 207 with what was inserted and the failing index.
   */
  @PlanGate('db_write')
  @Post('data/:entity/bulk')
  async createRecordsBulk(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: { documents?: unknown },
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const documents = parseBulkDocuments(body?.documents);
    const col = await this.collection(projectId, entity);
    const def = await this.dataEngine.getEntityDefinition(projectId, entity);
    const clean = documents.map((doc, i) => {
      try {
        return validateDocument(doc, def?.fields, { enforceRules: enforcesRules(def) });
      } catch (err: any) {
        const message = `documents[${i}]: ${err?.message ?? 'invalid document'}`;
        if (err instanceof UnprocessableEntityException) throw new UnprocessableEntityException(message);
        throw new BadRequestException(message);
      }
    });
    const inserted: unknown[] = [];
    for (let i = 0; i < documents.length; i++) {
      try {
        const doc = await col.insert(clean[i] as any, { userId: user?.sub });
        inserted.push(doc);
        // Same as a single insert: a platform-mode entity embeds the record in the background.
        this.vectorJobs.afterWrite(projectId, entity, doc?._id, def?.vectorConfig ?? null);
      } catch (err: any) {
        res.status(207);
        return { inserted: inserted.length, failedIndex: i, error: String(err?.message ?? err), data: inserted };
      }
    }
    return { inserted: inserted.length, data: inserted };
  }

  /**
   * Delete up to 500 documents in one request: `{ "ids": [...], "purge": false }`. Soft delete by
   * default; `purge: true` removes them for good. Ids with no document are listed in `notFound` and
   * do not fail the batch. Any other failure stops the batch: 207 with what was deleted and the failing id.
   */
  @Post('data/:entity/bulk-delete')
  async deleteRecordsBulk(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: { ids?: unknown; purge?: unknown },
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const ids = parseBulkIds(body?.ids);
    if (body?.purge !== undefined && typeof body.purge !== 'boolean') {
      throw new BadRequestException('"purge" must be true or false');
    }
    const purge = body?.purge === true;
    const col = await this.collection(projectId, entity);
    if (purge && typeof col.purge !== 'function') {
      throw new NotImplementedException(coded('DOCUMENT_PURGE_NOT_SUPPORTED', 'This data engine provider cannot purge documents'));
    }
    const deleted: string[] = [];
    const notFound: string[] = [];
    for (const id of ids) {
      try {
        if (purge) await col.purge!(id);
        else await col.delete(id, { userId: user?.sub });
        deleted.push(id);
      } catch (err: any) {
        const mapped = toHttpError(err);
        if (mapped instanceof HttpException && mapped.getStatus() === 404) {
          notFound.push(id);
          continue;
        }
        res.status(207);
        return { deleted: deleted.length, purged: purge, notFound, failedId: id, error: String(err?.message ?? err) };
      }
    }
    return { deleted: deleted.length, purged: purge, notFound };
  }

  @PlanGate('db_write')
  @Post('data/:entity')
  async createRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const col = await this.collection(projectId, entity);
    const def = await this.dataEngine.getEntityDefinition(projectId, entity);
    const clean = validateDocument(body, def?.fields, { enforceRules: enforcesRules(def) });
    let doc;
    try {
      doc = await col.insert(clean as any, { userId: user?.sub });
    } catch (err) {
      throw toHttpError(err);
    }
    // Platform-mode entity: queue the record's vector (never computed in this request).
    this.vectorJobs.afterWrite(projectId, entity, doc?._id, def?.vectorConfig ?? null);
    return doc;
  }

  @Get('data/:entity')
  async listRecords(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Query('filter') filterRaw?: string,
    @Query('sort') sortRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('includeSoftDeleted') includeSoftDeletedRaw?: string,
    @Query('cursor') cursorRaw?: string,
    @Query('fields') fieldsRaw?: string,
    // The name people try first; same switch as includeSoftDeleted.
    @Query('includeDeleted') includeDeletedRaw?: string,
  ) {
    this.assertEngineAvailable();

    const col = await this.collection(projectId, entity);

    const filter = parseFilterParam(filterRaw);
    const sort = parseSortParam(sortRaw);
    const { limit, offset } = parsePagingParams(limitRaw, offsetRaw, cursorRaw);
    const fields = parseFieldsParam(fieldsRaw);

    let page;
    try {
      page = await col.query({
        entity,
        filter,
        sort,
        limit,
        offset,
        // Soft-deleted documents are listed only when asked for (they can be restored).
        includeSoftDeleted: includeSoftDeletedRaw === 'true' || includeDeletedRaw === 'true',
      });
    } catch (err: any) {
      throw toHttpError(err, 'query');
    }
    if (!fields || !Array.isArray(page?.data)) return page;
    return { ...page, data: page.data.map((d: any) => projectDocument(d, fields)) };
  }

  /** How many live documents match the filter: `{ "count": n }` (soft-deleted ones are not counted). */
  @Get('data/:entity/count')
  async countRecords(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Query('filter') filterRaw?: string,
  ) {
    this.assertEngineAvailable();
    const col = await this.collection(projectId, entity);
    const filter = parseFilterParam(filterRaw);
    try {
      return { count: await col.count(filter) };
    } catch (err: any) {
      throw toHttpError(err, 'query');
    }
  }

  @Get('data/:entity/:id')
  async getRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('fields') fieldsRaw?: string,
  ) {
    this.assertEngineAvailable();
    const fields = parseFieldsParam(fieldsRaw);
    const col = await this.collection(projectId, entity);
    const doc = await col.get(id).catch((err) => {
      throw toHttpError(err);
    });
    if (!doc) throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${id}" not found`, { id }));
    setEtag(res, doc);
    return projectDocument(doc as any, fields);
  }

  @PlanGate('db_write')
  @Patch('data/:entity/:id')
  async updateRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-match') ifMatchRaw?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const ifMatch = parseIfMatch(ifMatchRaw);
    const col = await this.collection(projectId, entity);
    const def = await this.dataEngine.getEntityDefinition(projectId, entity);
    const clean = validateDocument(body, def?.fields, { partial: true, enforceRules: enforcesRules(def) });
    let doc;
    try {
      doc = await col.update(id, clean as any, { userId: user?.sub, ifMatch });
    } catch (err) {
      throw toHttpError(err);
    }
    setEtag(res, doc);
    this.vectorJobs.afterWrite(projectId, entity, doc?._id, def?.vectorConfig ?? null);
    return doc;
  }

  @PlanGate('db_write')
  @Put('data/:entity/:id')
  async replaceRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-match') ifMatchRaw?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const ifMatch = parseIfMatch(ifMatchRaw);
    const col = await this.collection(projectId, entity);
    const def = await this.dataEngine.getEntityDefinition(projectId, entity);
    const clean = validateDocument(body, def?.fields, { enforceRules: enforcesRules(def) });
    let doc;
    try {
      doc = await col.replace(id, clean as any, { userId: user?.sub, ifMatch });
    } catch (err) {
      throw toHttpError(err);
    }
    setEtag(res, doc);
    this.vectorJobs.afterWrite(projectId, entity, doc?._id, def?.vectorConfig ?? null);
    return doc;
  }

  /**
   * Soft-delete a document; with `?purge=true` remove it for good (soft-deleted ones too), vector included.
   * A purge is scoped to this project and entity and recorded in the audit log as `data.document.purged`.
   */
  @Delete('data/:entity/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @CurrentUser() user?: JwtPayload,
    @Query('purge') purgeRaw?: string,
  ) {
    this.assertEngineAvailable();
    if (purgeRaw !== undefined && purgeRaw !== 'true' && purgeRaw !== 'false') {
      throw new BadRequestException('purge must be "true" or "false"');
    }
    const col = await this.collection(projectId, entity);
    if (purgeRaw === 'true') {
      if (typeof col.purge !== 'function') {
        throw new NotImplementedException(coded('DOCUMENT_PURGE_NOT_SUPPORTED', 'This data engine provider cannot purge documents'));
      }
      try {
        await col.purge(id);
      } catch (err) {
        throw toHttpError(err);
      }
      return;
    }
    try {
      await col.delete(id, { userId: user?.sub });
    } catch (err) {
      throw toHttpError(err);
    }
  }

  /** Bring a soft-deleted document back (#173). 404 when no deleted document has this id. */
  @PlanGate('db_write')
  @Post('data/:entity/:id/restore')
  async restoreRecord(
    @Param('projectId') projectId: string,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: JwtPayload,
  ) {
    this.assertEngineAvailable();
    const col = await this.collection(projectId, entity);
    if (typeof col.restore !== 'function') {
      throw new NotImplementedException(coded('DOCUMENT_RESTORE_NOT_SUPPORTED', 'This data engine provider cannot restore deleted documents'));
    }
    let doc;
    try {
      doc = await col.restore(id, { userId: user?.sub });
    } catch (err) {
      throw toHttpError(err);
    }
    setEtag(res, doc);
    // The vector was kept while deleted; the job re-checks it against the current text and model.
    this.vectorJobs.afterWrite(projectId, entity, doc?._id);
    return doc;
  }

  // ── Health ───────────────────────────────────────────

  @Get('data-engine/health')
  @AnonKeyAllowed() // liveness only
  async health(@Param('projectId') projectId: string) {
    const available = this.dataEngine.isAvailable();
    const reachable = available ? await this.dataEngine.ping() : false;
    return { available, reachable };
  }

  // ── Helpers ──────────────────────────────────────────

  /**
   * The entity's collection. An unknown entity is the engine's 404 and stays
   * one; only a real engine outage is a 503, without its internal message.
   */
  private async collection(projectId: string, entity: string) {
    try {
      return await this.dataEngine.getEntityCollection(projectId, entity);
    } catch (err: any) {
      const mapped = toHttpError(err);
      if (mapped instanceof HttpException) throw mapped;
      if (typeof err?.status === 'number') throw err;
      throw new ServiceUnavailableException(coded('DATA_ENGINE_UNAVAILABLE', 'The data engine is unavailable right now. Try again shortly.'));
    }
  }

  private assertEngineAvailable(): void {
    if (!this.dataEngine.isAvailable()) {
      throw new ServiceUnavailableException(
        coded('DATA_ENGINE_STARTING', 'Data Engine is temporarily unavailable. The backing store may still be starting up — please try again in a moment.'),
      );
    }
  }
}
