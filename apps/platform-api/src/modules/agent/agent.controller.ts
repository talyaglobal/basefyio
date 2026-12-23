import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AgentService } from './agent.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { MissingTablesInterceptor } from '../../common/interceptors/missing-tables.interceptor';
import { ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { CreateThreadDto } from './dto/create-thread.dto';
import { AddMessageDto } from './dto/add-message.dto';
import { ListThreadsQuery } from './dto/list-threads.query';
import { ListMessagesQuery } from './dto/list-messages.query';

/**
 * Agent threads and memory.
  *
  * These rows live in the platform database rather than the project's, so there
  * is no row-level policy behind them, and no handler checks that a thread
  * belongs to the caller. Until that ownership check exists a browser cannot be
  * allowed to read threads at all — it would read every user's.
 */
@Controller('projects/:projectId/agent')
@UseGuards(JwtOrApiKeyGuard)
@UseInterceptors(MissingTablesInterceptor)
@ServiceKeyOnly()
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  // ── Threads ───────────────────────────────────────────

  @Post('threads')
  async createThread(
    @Param('projectId') projectId: string,
    @Body() body: CreateThreadDto,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.createThread(projectId, user?.sub, body);
  }

  @Get('threads')
  async listThreads(
    @Param('projectId') projectId: string,
    @Query() query: ListThreadsQuery,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.listThreads(projectId, user?.sub, query);
  }

  @Get('threads/:threadId')
  async getThread(
    @Param('projectId') projectId: string,
    @Param('threadId') threadId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.getThread(projectId, user?.sub, threadId);
  }

  // ── Messages ──────────────────────────────────────────

  @Get('threads/:threadId/messages')
  async listMessages(
    @Param('projectId') projectId: string,
    @Param('threadId') threadId: string,
    @Query() query: ListMessagesQuery,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.listMessages(projectId, user?.sub, threadId, query);
  }

  @Post('threads/:threadId/messages')
  async addMessage(
    @Param('projectId') projectId: string,
    @Param('threadId') threadId: string,
    @Body() body: AddMessageDto,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.addMessage(projectId, user?.sub, threadId, body);
  }

  // ── Memory ────────────────────────────────────────────

  @Get('memory')
  async listMemory(
    @Param('projectId') projectId: string,
    @Query('agentId') agentId?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.agent.listMemory(projectId, user?.sub, agentId);
  }
}
