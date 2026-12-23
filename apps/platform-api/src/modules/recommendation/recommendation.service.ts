import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { VectorStoreService } from '../embedding/vector-store.service';
import { RedisService } from '../redis/redis.service';
import type { EmbedJob } from '../embedding/types';

const SESSION_TTL_SECONDS = 4 * 3600; // 4 hours
const SESSION_BUCKET_MS = 4 * 3600 * 1000;
const MAX_RESULTS = 20;
/** Longer text costs embedding tokens and says nothing more about what the query does. */
const MAX_REFERENCE_CHARS = 8_000;

export interface RecommendedQuery {
  query: string;
  entityId: string;
  similarity: number;
  rowCount: number | null;
  duration: number | null;
}

export interface RecommendedPattern {
  query: string;
  entityId: string;
  similarity: number;
  projectId: string | null;
}

@Injectable()
export class RecommendationService {
  private readonly logger = new Logger(RecommendationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly embeddingService: EmbeddingService,
    private readonly vectorStore: VectorStoreService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Find SQL queries similar to the given reference query within the same project.
   * Used in the SQL editor to show "Similar queries" after execution.
   */
  async getSimilarQueries(
    userId: string,
    projectId: string,
    referenceQuery: string,
    requested = 5,
  ): Promise<RecommendedQuery[]> {
    const reference = this.referenceText(referenceQuery);
    if (!reference) return [];
    if (!(await this.hasProjectAccess(userId, projectId))) return [];
    const limit = Math.min(Math.max(requested, 1), MAX_RESULTS);

    const embedding = await this.embeddingService.generateEmbedding(reference);
    if (!embedding) return [];

    const similar = await this.vectorStore.findSimilar(embedding, {
      entityTypes: ['sql_audit_log'],
      projectId,
      threshold: 0.35,
      limit: limit * 3,
    });

    if (similar.length === 0) return [];

    // Hydrate with audit log data
    const entityIds = similar.map((s) => s.entityId);
    const auditLogs = await this.prisma.sqlAuditLog.findMany({
      where: { id: { in: entityIds } },
      select: { id: true, query: true, rowCount: true, duration: true },
    });
    const logMap = new Map(auditLogs.map((l) => [l.id, l]));

    const normalizedRef = this.normalizeQuery(reference);
    const seen = new Set<string>();
    const results: RecommendedQuery[] = [];

    for (const item of similar) {
      const log = logMap.get(item.entityId);
      if (!log) continue;

      const normalized = this.normalizeQuery(log.query);
      // Skip if it's essentially the same query as the reference
      if (normalized === normalizedRef) continue;
      // Skip near-duplicates within the result set
      if (seen.has(normalized)) continue;
      seen.add(normalized);

      results.push({
        query: log.query,
        entityId: item.entityId,
        similarity: item.score,
        rowCount: log.rowCount,
        duration: log.duration,
      });

      if (results.length >= limit) break;
    }

    return results;
  }

  /**
   * Find SQL patterns used across the entire team (cross-project).
   * Used to surface "Patterns from your other projects" suggestions.
   */
  async getRelatedPatterns(
    userId: string,
    teamId: string,
    referenceQuery: string,
    requested = 3,
  ): Promise<RecommendedPattern[]> {
    const reference = this.referenceText(referenceQuery);
    if (!reference) return [];
    if (!(await this.hasTeamAccess(userId, teamId))) return [];
    const limit = Math.min(Math.max(requested, 1), MAX_RESULTS);

    const embedding = await this.embeddingService.generateEmbedding(reference);
    if (!embedding) return [];

    const similar = await this.vectorStore.findSimilar(embedding, {
      entityTypes: ['sql_audit_log'],
      teamId,
      threshold: 0.3,
      limit: limit * 3,
    });

    if (similar.length === 0) return [];

    const entityIds = similar.map((s) => s.entityId);
    const auditLogs = await this.prisma.sqlAuditLog.findMany({
      where: { id: { in: entityIds } },
      select: { id: true, query: true },
    });
    const logMap = new Map(auditLogs.map((l) => [l.id, l]));

    const normalizedRef = this.normalizeQuery(reference);
    const seen = new Set<string>();
    const results: RecommendedPattern[] = [];

    for (const item of similar) {
      const log = logMap.get(item.entityId);
      if (!log) continue;

      const normalized = this.normalizeQuery(log.query);
      if (normalized === normalizedRef) continue;
      if (seen.has(normalized)) continue;
      seen.add(normalized);

      results.push({
        query: log.query,
        entityId: item.entityId,
        similarity: item.score,
        projectId: item.projectId,
      });

      if (results.length >= limit) break;
    }

    return results;
  }

  /**
   * Build or refresh a "behavior session" embedding for the user.
   * Represents the user's recent SQL activity as a single vector.
   * Stored in Redis with 4h TTL; only recomputed when expired.
   */
  async indexUserSession(userId: string, projectId: string): Promise<void> {
    try {
      if (!(await this.hasProjectAccess(userId, projectId))) return;

      const bucket = Math.floor(Date.now() / SESSION_BUCKET_MS);
      const sessionKey = `emb:session:${userId}:${projectId}:${bucket}`;

      const existing = await this.redis.get(sessionKey);
      if (existing) return; // Already indexed this session window

      const recentLogs = await this.prisma.sqlAuditLog.findMany({
        where: { projectId, userId, error: null },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, query: true },
      });

      if (recentLogs.length === 0) return;

      const sessionText = recentLogs
        .map((l) => l.query.replace(/\s+/g, ' ').trim().slice(0, 200))
        .join(' | ');

      const job: EmbedJob = {
        entityType: 'user_behavior_session',
        entityId: `${userId}:${projectId}:${bucket}`,
        content: sessionText,
        projectId,
      };

      this.embeddingService.enqueueJob([job], 10);

      // Mark session as indexed (value irrelevant — just presence matters)
      await this.redis.set(sessionKey, '1', SESSION_TTL_SECONDS);
    } catch (err: any) {
      this.logger.warn('Failed to index user session', err?.message);
    }
  }

  /** The query to compare with; empty when the caller sent none (or a repeated parameter). */
  private referenceText(query: unknown): string {
    return typeof query === 'string' ? query.trim().slice(0, MAX_REFERENCE_CHARS) : '';
  }

  private normalizeQuery(query: string): string {
    return query
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\r\n]*/g, ' ')
      .replace(/'[^']*'/g, '?') // string literals
      .replace(/\b\d+\b/g, '?') // numeric literals
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 300);
  }

  /**
   * True when the project exists, is active and belongs to a team the caller
   * is a member of. Non-throwing: callers return no results when false.
   */
  private async hasProjectAccess(userId: string, projectId: string): Promise<boolean> {
    if (!userId || !projectId) return false;
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { teamId: true },
    });
    if (!project) return false;
    return this.hasTeamAccess(userId, project.teamId);
  }

  /** True when the caller is a member of the team. Non-throwing. */
  private async hasTeamAccess(userId: string, teamId: string): Promise<boolean> {
    if (!userId || !teamId) return false;
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { userId: true },
    });
    return !!membership;
  }
}
