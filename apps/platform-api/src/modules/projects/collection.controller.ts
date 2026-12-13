import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { CollectionService } from './collection.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';

/** A query parameter that must hold JSON: malformed input is a 400 naming the parameter, not a 500. */
export function parseJsonQuery(name: string, raw?: string): any {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestException(`Query parameter "${name}" must be valid JSON`);
  }
}

/**
 * Document collections, administrative side.
  *
  * Connects as the database owner with no role switch, so RLS does not apply:
  * create and drop collections, read every document, and a filter-driven bulk
  * delete that empties the collection when the filter is empty.
  *
  * The browser-facing equivalent is /rest/v1/collections, which runs under
  * SET LOCAL ROLE and is governed by policy.
 */
@Controller('projects/:projectId/collections')
@UseGuards(JwtOrApiKeyGuard)
@ServiceKeyOnly()
export class CollectionController {
  constructor(
    private readonly collectionService: CollectionService,
    private readonly activity: ProjectActivityService,
  ) {}

  @Get()
  async listCollections(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.collectionService.listCollections(projectId, user?.sub);
  }

  @PlanGate('db_write')
  @Post()
  async createCollection(
    @Param('projectId') projectId: string,
    @Body() body: { name: string },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.createCollection(
      projectId,
      body.name,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_CREATED,
      title: `Collection created: ${body.name}`,
    });
    return result;
  }

  @Delete(':collectionName')
  async dropCollection(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.dropCollection(
      projectId,
      collectionName,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DROPPED,
      title: `Collection dropped: ${collectionName}`,
    });
    return result;
  }

  /* ─────────────── Documents ─────────────── */

  @Get(':collectionName/documents')
  async findDocuments(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Query('filter') filterRaw?: string,
    @Query('sort') sortRaw?: string,
    @Query('project') projectRaw?: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit?: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset?: number,
    @CurrentUser() user?: JwtPayload,
  ) {
    const filter = parseJsonQuery('filter', filterRaw);
    const sort = parseJsonQuery('sort', sortRaw);
    const project = parseJsonQuery('project', projectRaw);

    return this.collectionService.findDocuments(
      projectId,
      collectionName,
      { filter, sort, project, limit, offset },
      user?.sub,
    );
  }

  @PlanGate('db_write')
  @Post(':collectionName/documents')
  async insertDocuments(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Body() body: Record<string, unknown> | Record<string, unknown>[],
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.insertDocument(
      projectId,
      collectionName,
      body,
      user?.sub,
    );
    const count = Array.isArray(body) ? body.length : 1;
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DOCUMENT_INSERTED,
      title: `Document(s) inserted: ${collectionName}`,
      detail: `${count} document(s)`,
    });
    return result;
  }

  @Get(':collectionName/documents/:docId')
  async getDocument(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Param('docId') docId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.collectionService.findDocumentById(
      projectId,
      collectionName,
      docId,
      user?.sub,
    );
  }

  @PlanGate('db_write')
  @Patch(':collectionName/documents/:docId')
  async updateDocument(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Param('docId') docId: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.updateDocument(
      projectId,
      collectionName,
      docId,
      body,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DOCUMENT_UPDATED,
      title: `Document updated: ${collectionName}`,
      detail: `id: ${docId}`,
    });
    return result;
  }

  @PlanGate('db_write')
  @Put(':collectionName/documents/:docId')
  async replaceDocument(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Param('docId') docId: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.replaceDocument(
      projectId,
      collectionName,
      docId,
      body,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DOCUMENT_REPLACED,
      title: `Document replaced: ${collectionName}`,
      detail: `id: ${docId}`,
    });
    return result;
  }

  @Delete(':collectionName/documents/:docId')
  async deleteDocument(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Param('docId') docId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.deleteDocument(
      projectId,
      collectionName,
      docId,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DOCUMENT_DELETED,
      title: `Document deleted: ${collectionName}`,
      detail: `id: ${docId}`,
    });
    return result;
  }

  @Delete(':collectionName/documents')
  async bulkDeleteDocuments(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Body() body: { filter: Record<string, unknown> },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.collectionService.deleteDocuments(
      projectId,
      collectionName,
      body.filter,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.COLLECTION_DOCUMENT_DELETED,
      title: `Bulk delete: ${collectionName}`,
      detail: `${result.deleted} document(s) deleted`,
    });
    return result;
  }

  /* ─────────────── Count & Index ─────────────── */

  @Get(':collectionName/count')
  async countDocuments(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Query('filter') filterRaw?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const filter = parseJsonQuery('filter', filterRaw);
    return this.collectionService.countDocuments(
      projectId,
      collectionName,
      filter,
      user?.sub,
    );
  }

  @Get(':collectionName/indexes')
  async listIndexes(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.collectionService.listIndexes(projectId, collectionName, user?.sub);
  }

  @Delete(':collectionName/indexes/:indexName')
  async removeIndex(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Param('indexName') indexName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.collectionService.removeIndex(projectId, collectionName, indexName, user?.sub);
  }

  @PlanGate('db_write')
  @Post(':collectionName/indexes')
  async createIndex(
    @Param('projectId') projectId: string,
    @Param('collectionName') collectionName: string,
    @Body() body: { fieldPath: string; unique?: unknown },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.collectionService.createIndex(
      projectId,
      collectionName,
      body?.fieldPath,
      user?.sub,
      { unique: body?.unique },
    );
  }
}
