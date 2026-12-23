import {
  Controller,
  HttpCode,
  Post,
  Delete,
  Get,
  Body,
  Query,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import {
  AnonKeyAllowed,
  AuthenticatedKeyOnly,
  ServiceKeyOnly,
} from '../../common/decorators/api-key-scope.decorator';
import { TenantEmbeddingService } from './tenant-embedding.service';

/** The status fields a public-key caller may read (#631). */
export function publicEmbeddingStatus(status: { pgvectorEnabled: boolean; dimensions: number | null }) {
  return {
    enabled: status.pgvectorEnabled === true,
    pgvectorEnabled: status.pgvectorEnabled === true,
    dimensions: status.dimensions ?? null,
  };
}

@Controller('rest/v1/embeddings')
@UseGuards(ApiKeyGuard)
export class TenantEmbeddingPublicController {
  constructor(private readonly tenantEmbedding: TenantEmbeddingService) {}

  /**
   * Store a text chunk with its embedding.
   * Requires: service_role or authenticated role.
   *
   * POST /rest/v1/embeddings
   * Body: { content, namespace?, metadata? }
   */
  @Post()
  @ServiceKeyOnly()
  async store(
    @Body()
    body: {
      content: string;
      namespace?: string;
      metadata?: Record<string, unknown>;
    },
    @Req() req: Request,
  ) {
    const payload = this.getPayload(req);
    this.assertWriteAccess(payload);
    return this.tenantEmbedding.store(payload.projectId, body);
  }

  /**
   * Store multiple text chunks in one call.
   * Requires: service_role or authenticated role.
   *
   * POST /rest/v1/embeddings/batch
   * Body: { items: [{ content, namespace?, metadata? }, ...] }
   */
  @Post('batch')
  @ServiceKeyOnly()
  async storeBatch(
    @Body()
    body: {
      items: Array<{
        content: string;
        namespace?: string;
        metadata?: Record<string, unknown>;
      }>;
    },
    @Req() req: Request,
  ) {
    const payload = this.getPayload(req);
    this.assertWriteAccess(payload);
    return this.tenantEmbedding.storeBatch(payload.projectId, body.items);
  }

  /**
   * Semantic search across stored embeddings.
   * Available to all roles (anon, authenticated, service_role).
   *
   * POST /rest/v1/embeddings/search
   * Body: { query, namespace?, threshold?, limit?, filter? }
   */
  @Post('search')
  // A search reads, it creates nothing: 200, not Nest's default 201 for POST (#24).
  @HttpCode(200)
  @AuthenticatedKeyOnly()
  async search(
    @Body()
    body: {
      query: string;
      namespace?: string;
      threshold?: number;
      limit?: number;
      filter?: Record<string, unknown>;
    },
    @Req() req: Request,
  ) {
    const payload = this.getPayload(req);
    return this.tenantEmbedding.search(payload.projectId, body);
  }

  /**
   * Delete embeddings by IDs.
   * Requires: service_role or authenticated role.
   *
   * DELETE /rest/v1/embeddings
   * Body: { ids: ["uuid1", "uuid2"] }
   */
  @Delete()
  @ServiceKeyOnly()
  async deleteByIds(
    @Body() body: { ids: string[] },
    @Req() req: Request,
  ) {
    const payload = this.getPayload(req);
    this.assertWriteAccess(payload);
    const deleted = await this.tenantEmbedding.deleteByIds(
      payload.projectId,
      body.ids,
    );
    return { deleted };
  }

  /**
   * Delete all embeddings in a namespace.
   * Requires: service_role.
   *
   * DELETE /rest/v1/embeddings/namespace/:namespace
   */
  @Delete('namespace')
  @ServiceKeyOnly()
  async deleteByNamespace(
    @Body() body: { namespace: string },
    @Req() req: Request,
  ) {
    const payload = this.getPayload(req);
    if (payload.role !== 'service') {
      throw new ForbiddenException(
        'Namespace deletion requires service_role key',
      );
    }
    const deleted = await this.tenantEmbedding.deleteByNamespace(
      payload.projectId,
      body.namespace,
    );
    return { deleted };
  }

  /**
   * Get embedding status for the project.
   *
   * GET /rest/v1/embeddings/status
   *
   * The public key (with or without an end-user token) gets only what an app needs to decide
   * whether to offer search: `{ enabled, pgvectorEnabled, dimensions }`. The provider, model, key
   * source, base URL, row count and the rest are for the service key and the dashboard (#631);
   * `/disclosure` remains the public statement of where text is processed.
   */
  @Get('status')
  @AnonKeyAllowed()
  async status(@Req() req: Request) {
    const payload = this.getPayload(req);
    const status = await this.tenantEmbedding.getStatus(payload.projectId);
    if (payload.role === 'service') return status;
    return publicEmbeddingStatus(status);
  }

  /**
   * Which provider, model and country the project's text goes to, so an app
   * can show its own users where their data is processed.
   *
   * GET /rest/v1/embeddings/disclosure
   */
  @Get('disclosure')
  @AnonKeyAllowed()
  async disclosure(@Req() req: Request) {
    const payload = this.getPayload(req);
    return this.tenantEmbedding.getDisclosure(payload.projectId);
  }

  private getPayload(req: Request): ApiKeyPayload {
    const payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new ForbiddenException('API key required');
    return payload;
  }

  /**
   * Kept for the error message it produces, but it is no longer the control.
   *
   * It passes for dbRole 'authenticated', which an anon key reaches by simply
   * carrying any valid end-user token — so it read as a service-key check
   * while admitting the public key. Every write route now declares
   * @ServiceKeyOnly(), which the guard enforces before the handler runs.
   */
  private assertWriteAccess(payload: ApiKeyPayload): void {
    if (payload.dbRole === 'anon') {
      throw new ForbiddenException(
        'Write access requires authenticated or service_role key',
      );
    }
  }
}
