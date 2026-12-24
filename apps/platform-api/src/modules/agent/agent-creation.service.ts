import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import { AgentCreationRepository, isUniqueViolation, type CreateVersionInput } from './agent-creation.repository';
import type { CreateAgentDto } from './dto/create-agent.dto';
import type { UpdateAgentDto } from './dto/update-agent.dto';
import type { CreateAgentVersionDto } from './dto/create-agent-version.dto';
import type { ListAgentsQuery } from './dto/list-agents.query';
import { coded } from '../../common/errors/coded';

const VERSION_ATTEMPTS = 5;

const slugTaken = (slug: string) =>
  new ConflictException(coded('AGENT_SLUG_TAKEN', `Agent with slug "${slug}" already exists in this project`, { slug }));

@Injectable()
export class AgentCreationService {
  private readonly logger = new Logger(AgentCreationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AgentCreationRepository,
    private readonly activity: ProjectActivityService,
  ) {}

  // ── Agents ────────────────────────────────────────────

  async createAgent(
    projectId: string,
    userId: string | undefined,
    body: CreateAgentDto,
  ) {
    const project = await this.assertProjectAccess(projectId, userId);

    const existing = await this.repo.getAgentBySlug(projectId, body.slug);
    if (existing) {
      throw slugTaken(body.slug);
    }

    const agent = await this.repo.createAgent({
      projectId,
      teamId: project.teamId,
      name: body.name,
      slug: body.slug,
      description: body.description ?? null,
      status: body.status ?? 'draft',
      createdBy: userId ?? null,
    }).catch((err: unknown) => {
      throw isUniqueViolation(err) ? slugTaken(body.slug) : err;
    });

    await this.activity.append(projectId, {
      userId: userId ?? null,
      kind: ProjectActivityKind.AGENT_CREATED,
      title: `Agent "${body.name}" created`,
      metadata: { agentId: agent.id, slug: agent.slug },
    });

    return agent;
  }

  async listAgents(
    projectId: string,
    userId: string | undefined,
    query: ListAgentsQuery,
  ) {
    await this.assertProjectAccess(projectId, userId);
    return this.repo.listAgents(projectId, {
      status: query.status,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
  }

  async getAgent(
    projectId: string,
    userId: string | undefined,
    agentId: string,
  ) {
    await this.assertProjectAccess(projectId, userId);
    const agent = await this.repo.getAgent(projectId, agentId);
    if (!agent) throw new NotFoundException(coded('AGENT_NOT_FOUND', 'Agent not found'));
    return agent;
  }

  async updateAgent(
    projectId: string,
    userId: string | undefined,
    agentId: string,
    body: UpdateAgentDto,
  ) {
    await this.assertProjectAccess(projectId, userId);
    const agent = await this.repo.getAgent(projectId, agentId);
    if (!agent) throw new NotFoundException(coded('AGENT_NOT_FOUND', 'Agent not found'));

    await this.repo.patchAgent(projectId, agentId, {
      name: body.name,
      description: body.description ?? undefined,
      status: body.status,
    });

    return this.repo.getAgent(projectId, agentId);
  }

  // ── Versions ──────────────────────────────────────────

  async createVersion(
    projectId: string,
    userId: string | undefined,
    agentId: string,
    body: CreateAgentVersionDto,
  ) {
    await this.assertProjectAccess(projectId, userId);
    const agent = await this.repo.getAgent(projectId, agentId);
    if (!agent) throw new NotFoundException(coded('AGENT_NOT_FOUND', 'Agent not found'));

    const version = await this.insertVersion({
      agentId,
      systemPrompt: body.systemPrompt,
      model: body.model,
      provider: body.provider,
      temperature: body.temperature,
      maxTokens: body.maxTokens,
      maxSteps: body.maxSteps,
      toolsConfig: body.toolIds ? { toolIds: body.toolIds } : undefined,
      modelConfig: body.modelConfig,
      createdBy: userId ?? null,
    });

    // Promote to current version automatically.
    await this.repo.patchAgent(projectId, agentId, {
      currentVersionId: version.id,
    });

    return version;
  }

  async listVersions(
    projectId: string,
    userId: string | undefined,
    agentId: string,
  ) {
    await this.assertProjectAccess(projectId, userId);
    const agent = await this.repo.getAgent(projectId, agentId);
    if (!agent) throw new NotFoundException(coded('AGENT_NOT_FOUND', 'Agent not found'));
    return this.repo.listVersions(agentId);
  }

  // ── Tools catalogue ───────────────────────────────────

  async listTools(projectId: string, userId: string | undefined) {
    await this.assertProjectAccess(projectId, userId);
    return this.repo.listEnabledTools();
  }

  // ── Runs (skeleton — execution in runner commit) ──────

  async cancelRun(
    projectId: string,
    userId: string | undefined,
    agentId: string,
    runId: string,
  ) {
    await this.assertProjectAccess(projectId, userId);
    const run = await this.repo.getRun(projectId, runId);
    if (!run) throw new NotFoundException(coded('AGENT_RUN_NOT_FOUND', 'Run not found'));
    if (run.agentId !== agentId) throw new NotFoundException(coded('AGENT_RUN_NOT_FOUND', 'Run not found'));

    if (run.status !== 'running') {
      throw new ConflictException(`Run is already ${run.status}`);
    }

    if (!(await this.repo.finishRun(runId, { status: 'cancelled' }))) {
      throw new ConflictException(coded('AGENT_RUN_ENDED', 'Run has already ended'));
    }

    return { runId, status: 'cancelled' };
  }

  // ── Helpers ───────────────────────────────────────────

  /** The number is read and then written, so two versions saved at once can pick the same one: take the next. */
  private async insertVersion(input: Omit<CreateVersionInput, 'version'>) {
    for (let attempt = 1; ; attempt++) {
      const version = await this.repo.nextVersionNumber(input.agentId);
      try {
        return await this.repo.createVersion({ ...input, version });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt === VERSION_ATTEMPTS) {
          throw new ConflictException(coded('AGENT_VERSION_CONFLICT', 'Another version is being saved for this agent. Try again.'));
        }
      }
    }
  }

  private async assertProjectAccess(
    projectId: string,
    userId: string | undefined,
  ) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    if (userId) {
      const membership = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!membership) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    }
    return project;
  }
}
