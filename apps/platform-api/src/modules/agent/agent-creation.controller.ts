import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Response } from 'express';
import { AgentCreationService } from './agent-creation.service';
import { AgentRunnerService } from './agent-runner.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { MissingTablesInterceptor } from '../../common/interceptors/missing-tables.interceptor';
import { ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { CreateAgentDto } from './dto/create-agent.dto';
import { UpdateAgentDto } from './dto/update-agent.dto';
import { CreateAgentVersionDto } from './dto/create-agent-version.dto';
import { ListAgentsQuery } from './dto/list-agents.query';
import { CreateRunDto } from './dto/create-run.dto';

/**
 * Agent definitions and runs.
  *
  * An agent definition is configuration: rewriting its prompt or tools hijacks
  * what it does. Starting a run bills LLM inference with no per-caller cap.
 */
@Controller('projects/:projectId/agents')
@UseGuards(JwtOrApiKeyGuard)
@UseInterceptors(MissingTablesInterceptor)
@ServiceKeyOnly()
export class AgentCreationController {
  constructor(
    private readonly agentCreation: AgentCreationService,
    private readonly runner: AgentRunnerService,
  ) {}

  // ── Agents ────────────────────────────────────────────

  @Post()
  async createAgent(
    @Param('projectId') projectId: string,
    @Body() body: CreateAgentDto,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.createAgent(projectId, user?.sub, body);
  }

  @Get()
  async listAgents(
    @Param('projectId') projectId: string,
    @Query() query: ListAgentsQuery,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.listAgents(projectId, user?.sub, query);
  }

  @Get(':agentId')
  async getAgent(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.getAgent(projectId, user?.sub, agentId);
  }

  @Patch(':agentId')
  async updateAgent(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @Body() body: UpdateAgentDto,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.updateAgent(
      projectId,
      user?.sub,
      agentId,
      body,
    );
  }

  // ── Versions ──────────────────────────────────────────

  @Post(':agentId/versions')
  async createVersion(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @Body() body: CreateAgentVersionDto,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.createVersion(
      projectId,
      user?.sub,
      agentId,
      body,
    );
  }

  @Get(':agentId/versions')
  async listVersions(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.listVersions(projectId, user?.sub, agentId);
  }

  // ── Tools ─────────────────────────────────────────────

  @Get('-/tools')
  async listTools(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.listTools(projectId, user?.sub);
  }

  // ── Runs ──────────────────────────────────────────────

  @Post(':agentId/runs')
  async startRun(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @Body() body: CreateRunDto,
    @Res() res: Response,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.runner.run(projectId, user?.sub, agentId, body, res);
  }

  @Post(':agentId/runs/:runId/cancel')
  async cancelRun(
    @Param('projectId') projectId: string,
    @Param('agentId') agentId: string,
    @Param('runId') runId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agentCreation.cancelRun(
      projectId,
      user?.sub,
      agentId,
      runId,
    );
  }
}
