import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { SchemaIndexerService } from '../embedding/schema-indexer.service';
import { escapeLike } from '../../common/utils/escape-like';
import { coded } from '../../common/errors/coded';
import { activityCodes } from '../../common/text-codes/text-codes';

/** Stored in DB `kind` — keep lowercase dot notation for API stability */
export const ProjectActivityKind = {
  SUPABASE_IMPORT_COMPLETED: 'supabase_import.completed',
  SUPABASE_IMPORT_FAILED: 'supabase_import.failed',
  SUPABASE_IMPORT_CANCELLED: 'supabase_import.cancelled',
  FIRESTORE_MIGRATION_COMPLETED: 'firestore_migration.completed',
  FIRESTORE_MIGRATION_FAILED: 'firestore_migration.failed',
  FIRESTORE_MIGRATION_CANCELLED: 'firestore_migration.cancelled',
  POSTGRES_MIGRATION_COMPLETED: 'postgres_migration.completed',
  POSTGRES_MIGRATION_FAILED: 'postgres_migration.failed',
  POSTGRES_MIGRATION_CANCELLED: 'postgres_migration.cancelled',
  MONGODB_MIGRATION_COMPLETED: 'mongodb_migration.completed',
  MONGODB_MIGRATION_FAILED: 'mongodb_migration.failed',
  MONGODB_MIGRATION_CANCELLED: 'mongodb_migration.cancelled',
  MYSQL_MIGRATION_COMPLETED: 'mysql_migration.completed',
  MYSQL_MIGRATION_FAILED: 'mysql_migration.failed',
  MYSQL_MIGRATION_CANCELLED: 'mysql_migration.cancelled',
  MSSQL_MIGRATION_COMPLETED: 'mssql_migration.completed',
  MSSQL_MIGRATION_FAILED: 'mssql_migration.failed',
  MSSQL_MIGRATION_CANCELLED: 'mssql_migration.cancelled',
  POCKETBASE_MIGRATION_COMPLETED: 'pocketbase_migration.completed',
  POCKETBASE_MIGRATION_FAILED: 'pocketbase_migration.failed',
  POCKETBASE_MIGRATION_CANCELLED: 'pocketbase_migration.cancelled',
  APPWRITE_MIGRATION_COMPLETED: 'appwrite_migration.completed',
  APPWRITE_MIGRATION_FAILED: 'appwrite_migration.failed',
  APPWRITE_MIGRATION_CANCELLED: 'appwrite_migration.cancelled',
  COUCHBASE_MIGRATION_COMPLETED: 'couchbase_migration.completed',
  COUCHBASE_MIGRATION_FAILED: 'couchbase_migration.failed',
  COUCHBASE_MIGRATION_CANCELLED: 'couchbase_migration.cancelled',
  PROJECT_ZIP_IMPORTED: 'project.zip_imported',
  PROJECT_CREATED: 'project.created',
  PROJECT_UPDATED: 'project.updated',
  PROJECT_DELETED: 'project.deleted',
  PROJECT_RESTORED: 'project.restored',
  PROJECT_DEACTIVATED: 'project.deactivated',
  PROJECT_REACTIVATED: 'project.reactivated',
  PROJECT_PITR_RESTORED: 'project.pitr_restored',
  PROJECT_PITR_FAILED: 'project.pitr_failed',
  PROJECT_PERMANENT_DELETE: 'project.permanent_delete',
  PROJECT_MOVED_TEAM: 'project.moved_team',
  PROJECT_SECRETS_REVEALED: 'project.secrets_revealed',
  SQL_EXECUTED: 'sql.executed',
  /** A successful statement that can change data or schema; open Data editors refresh on it (#149). */
  SQL_CHANGED: 'sql.changed',
  SQL_FAILED: 'sql.failed',
  DATA_QUERY_EXECUTED: 'data_query.executed',
  DATA_QUERY_FAILED: 'data_query.failed',
  INTEGRATION_GITHUB_CONNECTED: 'integration.github_connected',
  INTEGRATION_GITHUB_DISCONNECTED: 'integration.github_disconnected',
  INTEGRATION_VERCEL_CONNECTED: 'integration.vercel_connected',
  INTEGRATION_VERCEL_DISCONNECTED: 'integration.vercel_disconnected',
  INTEGRATION_BUILDFYIO_CONNECTED: 'integration.buildfyio_connected',
  INTEGRATION_BUILDFYIO_DISCONNECTED: 'integration.buildfyio_disconnected',
  INTEGRATION_BUILDFYIO_ENV_SYNCED: 'integration.buildfyio_env_synced',
  AUTH_CONFIG_UPDATED: 'auth.config_updated',
  TABLE_CREATED: 'table.created',
  TABLE_DROPPED: 'table.dropped',
  TABLE_RENAMED: 'table.renamed',
  TABLE_ROW_INSERTED: 'table.row_inserted',
  TABLE_ROW_UPDATED: 'table.row_updated',
  TABLE_ROW_DELETED: 'table.row_deleted',
  TABLE_ROWS_DEDUPLICATED: 'table.rows_deduplicated',
  TABLE_COLUMN_ADDED: 'table.column_added',
  TABLE_COLUMN_UPDATED: 'table.column_updated',
  TABLE_COLUMN_DELETED: 'table.column_deleted',
  TABLE_FK_ADDED: 'table.foreign_key_added',
  TABLE_FK_DELETED: 'table.foreign_key_deleted',
  DATA_IMPORT_STARTED: 'data_import.started',
  DATA_IMPORT_COMPLETED: 'data_import.completed',
  DATA_IMPORT_FAILED: 'data_import.failed',
  PROJECT_EXPORT_STARTED: 'project_export.started',
  PROJECT_BACKUP_RESTORE_STARTED: 'project_backup_restore.started',
  PROJECT_BACKUP_DELETED: 'project_backup.deleted',
  // Flows and embeddings were missing from the log (#27).
  FLOW_CREATED: 'flow.created',
  FLOW_UPDATED: 'flow.updated',
  FLOW_DELETED: 'flow.deleted',
  FLOW_TRIGGERED: 'flow.triggered',
  FLOW_RUN_FINISHED: 'flow.run_finished',
  FLOW_ENABLED: 'flow.enabled',
  FLOW_DISABLED: 'flow.disabled',
  EMBEDDINGS_ENABLED: 'embeddings.enabled',
  EMBEDDINGS_DISABLED: 'embeddings.disabled',
  EMBEDDING_KEY_UPDATED: 'embeddings.key_updated',
  EMBEDDING_PROVIDER_UPDATED: 'embeddings.provider_updated',
  PROJECT_BACKUP_VERIFIED: 'project_backup.verified',
  PROJECT_BACKUP_VERIFICATION_FAILED: 'project_backup.verification_failed',
  PROJECT_BACKUP_OFFSITE_COPIED: 'project_backup.offsite_copied',
  PROJECT_BRANCH_CREATED: 'project.branch_created',
  PROJECT_BRANCH_DELETED: 'project.branch_deleted',
  PROJECT_RLS_BOOTSTRAP: 'project.rls_bootstrap',
  STORAGE_BUCKET_CREATED: 'storage.bucket_created',
  STORAGE_BUCKET_UPDATED: 'storage.bucket_updated',
  STORAGE_BUCKET_DELETED: 'storage.bucket_deleted',
  STORAGE_OBJECT_UPLOADED: 'storage.object_uploaded',
  STORAGE_OBJECT_DELETED: 'storage.object_deleted',
  STORAGE_S3_KEY_CREATED: 'storage.s3_key_created',
  STORAGE_S3_KEY_REVOKED: 'storage.s3_key_revoked',
  AUTH_USER_CREATED: 'auth.user_created',
  AUTH_USER_UPDATED: 'auth.user_updated',
  AUTH_USER_PASSWORD_RESET: 'auth.user_password_reset',
  AUTH_USER_DELETED: 'auth.user_deleted',
  COLLECTION_CREATED: 'collection.created',
  COLLECTION_DROPPED: 'collection.dropped',
  COLLECTION_DOCUMENT_INSERTED: 'collection.document_inserted',
  COLLECTION_DOCUMENT_UPDATED: 'collection.document_updated',
  COLLECTION_DOCUMENT_REPLACED: 'collection.document_replaced',
  COLLECTION_DOCUMENT_DELETED: 'collection.document_deleted',
  RAG_DOCUMENT_REGISTERED: 'rag.document_registered',
  RAG_REINDEX_REQUESTED: 'rag.reindex_requested',
  RAG_INDEX_COMPLETED: 'rag.index_completed',
  AGENT_THREAD_CREATED: 'agent.thread_created',
  AGENT_MESSAGE_ADDED: 'agent.message_added',
  AGENT_TOOL_DENIED: 'agent.tool_denied',
  AGENT_CREATED: 'agent.created',
  AGENT_RUN_EXECUTED: 'agent.run_executed',
} as const;

export type ProjectActivityKindValue =
  (typeof ProjectActivityKind)[keyof typeof ProjectActivityKind];

@Injectable()
export class ProjectActivityService {
  private readonly logger = new Logger(ProjectActivityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeEventsService,
    private readonly schemaIndexer: SchemaIndexerService,
  ) {}

  async append(
    projectId: string,
    params: {
      userId?: string | null;
      kind: ProjectActivityKindValue;
      title: string;
      detail?: string | null;
      metadata?: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    try {
      const created = await this.prisma.projectActivityLog.create({
        data: {
          projectId,
          userId: params.userId ?? null,
          kind: params.kind,
          title: params.title.slice(0, 512),
          detail: params.detail?.slice(0, 8000) ?? null,
          ...(params.metadata != null
            ? { metadata: params.metadata }
            : {}),
        },
      });
      // Re-index project schema when tables are created or dropped so RAG
      // and semantic search always reflect the current table structure.
      const schemaChangingKinds: ProjectActivityKindValue[] = [
        ProjectActivityKind.TABLE_CREATED,
        ProjectActivityKind.TABLE_DROPPED,
        ProjectActivityKind.TABLE_RENAMED,
        ProjectActivityKind.PROJECT_CREATED,
        ProjectActivityKind.COLLECTION_CREATED,
        ProjectActivityKind.COLLECTION_DROPPED,
      ];
      if (schemaChangingKinds.includes(params.kind)) {
        // 5s delay: let the DDL transaction fully commit before we connect
        setTimeout(() => {
          this.schemaIndexer.indexProjectSchema(projectId).catch(() => {});
        }, 5000);
      }

      try {
        const project = await this.prisma.project.findUnique({
          where: { id: projectId },
          select: { teamId: true },
        });
        await this.realtime.publish({
          entityType: 'project_activity',
          action: 'activity_appended',
          entityId: created.id,
          actorUserId: params.userId ?? undefined,
          projectId,
          teamId: project?.teamId,
          payload: {
            kind: params.kind,
            title: params.title,
            detail: params.detail ?? null,
            ...activityCodes(params),
            // The name, so a row that arrives live never shows a bare user id (#27).
            actorName: await this.actorName(params.userId),
          },
        });
      } catch {
        // Realtime publish failures should not break activity logging.
      }
    } catch (err: any) {
      this.logger.warn(
        `project activity log failed (${params.kind}): ${err.message}`,
      );
    }
  }

  private async actorName(userId?: string | null): Promise<string> {
    if (!userId) return 'System';
    const u = await this.prisma.user
      .findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } })
      .catch(() => null);
    if (!u) return 'System';
    return [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email;
  }

  /**
   * Paginated activity feed for a single project. The DB happily holds tens of
   * thousands of rows per project (every table edit, every SQL exec, every
   * auth tweak) and the Project Logs page must be able to scroll back to the
   * very first event — so we accept `page`/`limit` instead of a hard cap and
   * return `total` so the UI can render real pagination.
   */
  async listForProject(
    projectId: string,
    userId: string,
    opts: { page?: number; limit?: number; q?: string; kind?: string; from?: Date; to?: Date } = {},
  ) {
    // A trashed project's history stays readable for its team during the
    // retention window (#190): the row only exists until the purge removes it.
    const project = await this.prisma.project.findFirst({
      where: { id: projectId },
      select: { id: true, teamId: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    // Clamp to sane bounds. 500 is generous — anyone wanting more uses paging.
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const page = Math.max(opts.page ?? 1, 1);
    const skip = (page - 1) * limit;

    // Search and filters run on the server over the whole history, not one page (#27).
    const q = opts.q?.trim() ? escapeLike(opts.q.trim()) : undefined;
    const where: Prisma.ProjectActivityLogWhereInput = {
      projectId,
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { detail: { contains: q, mode: 'insensitive' } },
              { kind: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(opts.kind ? { kind: { startsWith: opts.kind } } : {}),
      ...(opts.from || opts.to
        ? { createdAt: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lte: opts.to } : {}) } }
        : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.projectActivityLog.count({ where }),
      this.prisma.projectActivityLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          kind: true,
          title: true,
          detail: true,
          metadata: true,
          createdAt: true,
          userId: true,
        },
      }),
    ]);

    const userIds = Array.from(
      new Set(items.map((item) => item.userId).filter((v): v is string => !!v)),
    );
    const users =
      userIds.length > 0
        ? await this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          })
        : [];
    const userMap = new Map(
      users.map((u) => [
        u.id,
        [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email,
      ]),
    );

    return {
      items: items.map((item) => ({
        ...item,
        actorName: item.userId ? userMap.get(item.userId) || item.userId : 'System',
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
