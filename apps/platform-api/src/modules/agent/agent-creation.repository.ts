import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DRIZZLE } from '../../db/drizzle/drizzle.module';
import type { DrizzleDb } from '../../db/drizzle/client';
import {
  agents,
  agentVersions,
  agentTools,
  agentRuns,
  type Agent,
  type AgentVersion,
  type AgentTool,
  type AgentRun,
} from '../../db/drizzle/schema/agent-creation';

export interface CreateAgentInput {
  projectId: string;
  teamId: string;
  name: string;
  slug: string;
  description?: string | null;
  status?: 'draft' | 'active' | 'archived';
  createdBy?: string | null;
}

export interface CreateVersionInput {
  agentId: string;
  version: number;
  systemPrompt: string;
  model: string;
  provider?: 'openai' | 'nebius-private' | 'ollama';
  temperature?: number;
  maxTokens?: number;
  maxSteps?: number;
  toolsConfig?: { toolIds: string[]; [k: string]: unknown };
  modelConfig?: Record<string, unknown>;
  createdBy?: string | null;
}

export interface CreateRunInput {
  agentId: string;
  agentVersionId: string;
  threadId?: string | null;
  projectId: string;
}

/** Two requests picked the same slug or version number; the unique index let only one in. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

@Injectable()
export class AgentCreationRepository {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDb) {}

  // ── Agents ────────────────────────────────────────────

  async createAgent(input: CreateAgentInput): Promise<Agent> {
    const [row] = await this.db
      .insert(agents)
      .values({
        projectId: input.projectId,
        teamId: input.teamId,
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
        status: input.status ?? 'draft',
        createdBy: input.createdBy ?? null,
      })
      .returning();
    return row;
  }

  async getAgent(projectId: string, agentId: string): Promise<Agent | null> {
    const rows = await this.db
      .select()
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.projectId, projectId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getAgentBySlug(
    projectId: string,
    slug: string,
  ): Promise<Agent | null> {
    const rows = await this.db
      .select()
      .from(agents)
      .where(and(eq(agents.slug, slug), eq(agents.projectId, projectId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listAgents(
    projectId: string,
    opts: { status?: string; limit: number; offset: number },
  ): Promise<{ agents: Agent[]; total: number }> {
    const conditions = [eq(agents.projectId, projectId)];
    if (opts.status) {
      conditions.push(
        eq(agents.status, opts.status as 'draft' | 'active' | 'archived'),
      );
    }
    const where = and(...conditions);
    const [rows, [countRow]] = await Promise.all([
      this.db
        .select()
        .from(agents)
        .where(where)
        .orderBy(desc(agents.updatedAt))
        .limit(opts.limit)
        .offset(opts.offset),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(agents)
        .where(where),
    ]);
    return { agents: rows, total: countRow.count };
  }

  async patchAgent(
    projectId: string,
    agentId: string,
    patch: Partial<{
      name: string;
      description: string | null;
      status: 'draft' | 'active' | 'archived';
      currentVersionId: string | null;
    }>,
  ): Promise<void> {
    await this.db
      .update(agents)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(agents.id, agentId), eq(agents.projectId, projectId)));
  }

  // ── Versions ──────────────────────────────────────────

  async createVersion(input: CreateVersionInput): Promise<AgentVersion> {
    const [row] = await this.db
      .insert(agentVersions)
      .values({
        agentId: input.agentId,
        version: input.version,
        systemPrompt: input.systemPrompt,
        model: input.model,
        provider: input.provider ?? 'openai',
        temperature: input.temperature ?? 0.7,
        maxTokens: input.maxTokens ?? 4096,
        maxSteps: input.maxSteps ?? 10,
        toolsConfig: input.toolsConfig ?? { toolIds: [] },
        modelConfig: input.modelConfig ?? {},
        createdBy: input.createdBy ?? null,
      })
      .returning();
    return row;
  }

  async getVersion(
    agentId: string,
    versionId: string,
  ): Promise<AgentVersion | null> {
    const rows = await this.db
      .select()
      .from(agentVersions)
      .where(
        and(
          eq(agentVersions.id, versionId),
          eq(agentVersions.agentId, agentId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async listVersions(agentId: string): Promise<AgentVersion[]> {
    return this.db
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.agentId, agentId))
      .orderBy(desc(agentVersions.version));
  }

  async nextVersionNumber(agentId: string): Promise<number> {
    const [row] = await this.db
      .select({ max: sql<number>`coalesce(max(${agentVersions.version}), 0)` })
      .from(agentVersions)
      .where(eq(agentVersions.agentId, agentId));
    return (row?.max ?? 0) + 1;
  }

  // ── Tools ─────────────────────────────────────────────

  async listEnabledTools(): Promise<AgentTool[]> {
    return this.db
      .select()
      .from(agentTools)
      .where(eq(agentTools.enabled, true))
      .orderBy(agentTools.toolId);
  }

  async getTool(toolId: string): Promise<AgentTool | null> {
    const rows = await this.db
      .select()
      .from(agentTools)
      .where(eq(agentTools.toolId, toolId))
      .limit(1);
    return rows[0] ?? null;
  }

  // ── Runs ──────────────────────────────────────────────

  async createRun(input: CreateRunInput): Promise<AgentRun> {
    const [row] = await this.db
      .insert(agentRuns)
      .values({
        agentId: input.agentId,
        agentVersionId: input.agentVersionId,
        threadId: input.threadId ?? null,
        projectId: input.projectId,
        status: 'running',
      })
      .returning();
    return row;
  }

  /**
   * Ends a run that is still running; false when it had already ended. A run ends once: a cancel
   * and the runner's own finish can arrive together, and the later one must not rewrite the first.
   */
  async finishRun(
    runId: string,
    patch: {
      status: 'completed' | 'failed' | 'cancelled';
      stepCount?: number;
      latencyMs?: number | null;
      errorCode?: string | null;
      error?: string | null;
    },
  ): Promise<boolean> {
    const rows = await this.db
      .update(agentRuns)
      .set({ ...patch, finishedAt: new Date() })
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, 'running')))
      .returning({ id: agentRuns.id });
    return rows.length > 0;
  }

  async getRun(projectId: string, runId: string): Promise<AgentRun | null> {
    const rows = await this.db
      .select()
      .from(agentRuns)
      .where(
        and(eq(agentRuns.id, runId), eq(agentRuns.projectId, projectId)),
      )
      .limit(1);
    return rows[0] ?? null;
  }
}
