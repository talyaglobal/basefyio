import { aiEnabled, AI_DISABLED_MESSAGE } from '../../common/utils/ai-switch';
import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Response } from 'express';
import OpenAI from 'openai';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import { AgentCreationRepository } from './agent-creation.repository';
import { AgentRepository } from './agent.repository';
import { PolicyGatewayService, type PolicyContext, type PolicyDecision } from './policy-gateway.service';
import type { CreateRunDto } from './dto/create-run.dto';
import { Inject } from '@nestjs/common';
import {
  TOOL_ADAPTERS_TOKEN,
  type ToolAdapter,
} from './tool-adapters/tool-adapter.interface';
import { coded } from '../../common/errors/coded';

/** Messages of the thread that are sent to the model, newest ones. */
const HISTORY_LIMIT = 50;

export interface SseEvent {
  event: string;
  data: unknown;
}

function writeSse(res: Response, event: SseEvent): void {
  res.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
}

/**
 * Flow per run:
 *  1. Resolve agent + active version, create agent_run row.
 *  2. Optionally create / reuse a chat_thread.
 *  3. Emit run_start SSE.
 *  4. Step loop (≤ maxSteps):
 *     a. Send accumulated messages to LLM.
 *     b. If assistant reply has no tool_calls → emit final, break.
 *     c. For each tool_call:
 *        - PolicyGateway.evaluate → record policy event.
 *        - If denied → emit tool_denied, add tool message, continue loop.
 *        - If allowed → execute tool stub, record tool call, emit tool_end.
 *     d. Append assistant + tool messages, emit step.
 *  5. Patch agent_run to completed/failed, emit done.
 *
 * Nothing may throw between flushHeaders() and the try block: the exception filter
 * cannot answer once the stream is open, so the request would hang and the run would
 * stay `running` for ever.
 */
@Injectable()
export class AgentRunnerService {
  private readonly logger = new Logger(AgentRunnerService.name);

  private readonly adapters: Map<string, ToolAdapter>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly creationRepo: AgentCreationRepository,
    private readonly agentRepo: AgentRepository,
    private readonly policy: PolicyGatewayService,
    private readonly activity: ProjectActivityService,
    @Inject(TOOL_ADAPTERS_TOKEN) adapters: ToolAdapter[],
  ) {
    this.adapters = new Map(adapters.map((a) => [a.toolId, a]));
  }

  async run(
    projectId: string,
    userId: string | undefined,
    agentId: string,
    body: CreateRunDto,
    res: Response,
  ): Promise<void> {
    await this.assertProjectAccess(projectId, userId);
    // Before anything is stored or streamed, so the caller gets a plain 503.
    if (!aiEnabled()) throw new ServiceUnavailableException(coded('AI_SWITCHED_OFF', AI_DISABLED_MESSAGE));

    const agent = await this.creationRepo.getAgent(projectId, agentId);
    if (!agent) throw new NotFoundException(coded('AGENT_NOT_FOUND', 'Agent not found'));
    if (!agent.currentVersionId) {
      throw new BadRequestException(coded('AGENT_NO_ACTIVE_VERSION', 'Agent has no active version'));
    }
    if (agent.status === 'archived') {
      throw new BadRequestException(coded('AGENT_ARCHIVED', 'Cannot run an archived agent'));
    }

    const version = await this.creationRepo.getVersion(
      agentId,
      agent.currentVersionId,
    );
    if (!version) throw new NotFoundException(coded('AGENT_VERSION_NOT_FOUND', 'Agent version not found'));

    // Resolve or create thread.
    let threadId: string | null = body.threadId ?? null;
    if (threadId) {
      const thread = await this.agentRepo.getThread(projectId, threadId);
      if (!thread) throw new NotFoundException(coded('AGENT_THREAD_NOT_FOUND', 'Thread not found'));
    } else if (body.createThread !== false) {
      const thread = await this.agentRepo.createThread({
        projectId,
        agentId,
        title: body.threadTitle ?? null,
        createdBy: userId ?? null,
      });
      threadId = thread.id;
    }

    // Create run record.
    const run = await this.creationRepo.createRun({
      agentId,
      agentVersionId: version.id,
      threadId,
      projectId,
    });

    // SSE headers — must be set before any write.
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const startMs = Date.now();

    writeSse(res, {
      event: 'run_start',
      data: { runId: run.id, agentId, threadId, versionId: version.id },
    });

    let stepCount = 0;
    const maxSteps = version.maxSteps ?? 10;
    let finalContent: string | null = null;
    let cancelled = false;

    try {
      // Persist user message to thread.
      if (threadId && body.message) {
        await this.agentRepo.addMessage({
          threadId,
          projectId,
          role: 'user',
          content: body.message,
        });
      }

      // Build initial message array.
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
      if (version.systemPrompt) {
        messages.push({ role: 'system', content: version.systemPrompt });
      }

      // Load thread history if available.
      if (threadId) {
        const history = await this.agentRepo.listRecentMessages(projectId, threadId, HISTORY_LIMIT);
        for (const m of history) {
          if (m.role === 'user' || m.role === 'assistant') {
            messages.push({
              role: m.role as 'user' | 'assistant',
              content: m.content,
            });
          }
        }
      } else if (body.message) {
        // No thread: the history above is where the message normally comes from.
        messages.push({ role: 'user', content: body.message });
      }

      // Resolve enabled tools for this version.
      const toolIds: string[] =
        (version.toolsConfig as { toolIds?: string[] } | null)?.toolIds ?? [];
      const enabledTools = await this.creationRepo.listEnabledTools();
      const allowedTools = enabledTools.filter((t) => toolIds.includes(t.toolId));
      const grantedToolIds = new Set(allowedTools.map((t) => t.toolId));
      const openaiTools: OpenAI.Chat.ChatCompletionTool[] = allowedTools.map(
        (t) => ({
          type: 'function',
          function: {
            name: t.toolId,
            description: t.description ?? '',
            parameters: (t.inputSchema as Record<string, unknown>) ?? {},
          },
        }),
      );

      const client = new OpenAI({
        apiKey: process.env.OPENAI_API_KEY ?? '',
        baseURL: this.resolveBaseUrl(version.provider),
      });

      const policyCtx: PolicyContext = {
        projectId,
        agentId,
        runId: run.id,
        threadId,
        allowMutating: body.allowMutating ?? false,
      };

      while (stepCount < maxSteps) {
        if (await this.isCancelled(projectId, run.id)) {
          cancelled = true;
          break;
        }
        const completion = await client.chat.completions.create({
          model: version.model,
          messages,
          tools: openaiTools.length > 0 ? openaiTools : undefined,
          temperature: version.temperature ?? 0.7,
          max_tokens: version.maxTokens ?? 4096,
        });

        const choice = completion.choices[0];
        if (!choice) break;

        const assistantMsg = choice.message;
        messages.push(assistantMsg);
        stepCount++;

        writeSse(res, {
          event: 'step',
          data: {
            step: stepCount,
            role: 'assistant',
            content: assistantMsg.content ?? null,
            toolCalls: assistantMsg.tool_calls?.map((tc) => ({
              id: tc.id,
              toolId: tc.function.name,
            })),
          },
        });

        if (
          choice.finish_reason === 'stop' ||
          !assistantMsg.tool_calls?.length
        ) {
          finalContent = assistantMsg.content ?? null;
          break;
        }

        // Process tool calls.
        for (const toolCall of assistantMsg.tool_calls ?? []) {
          const toolId = toolCall.function.name;
          let toolInput: Record<string, unknown> = {};
          try {
            toolInput = JSON.parse(toolCall.function.arguments ?? '{}');
          } catch {
            /* malformed arguments — pass empty object */
          }

          writeSse(res, {
            event: 'tool_start',
            data: { toolCallId: toolCall.id, toolId, input: toolInput },
          });

          // The model names the tool, so the version's own list is checked again here.
          const decision: PolicyDecision = grantedToolIds.has(toolId)
            ? await this.policy.evaluate(toolId, policyCtx)
            : {
                allowed: false,
                reason: `Tool "${toolId}" is not enabled for this agent version`,
                reasonCode: 'TOOL_NOT_GRANTED',
              };

          const tcStart = Date.now();

          if (!decision.allowed) {
            // Record denied tool call + policy event.
            const tc = await this.agentRepo.recordToolCall({
              runId: run.id,
              threadId,
              projectId,
              toolId,
              input: toolInput,
              status: 'denied',
              deniedReason: decision.reason,
            });
            await this.agentRepo.recordPolicyEvent({
              runId: run.id,
              toolCallId: tc.id,
              projectId,
              decision: 'deny',
              reasonCode: decision.reasonCode,
            });

            writeSse(res, {
              event: 'tool_denied',
              data: {
                toolCallId: toolCall.id,
                toolId,
                reason: decision.reason,
                reasonCode: decision.reasonCode,
              },
            });

            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              content: JSON.stringify({
                error: 'TOOL_DENIED',
                reason: decision.reason,
              }),
            });
            continue;
          }

          // Allowed — dispatch to real adapter (falls back to stub if unknown).
          let output: Record<string, unknown> = {};
          let toolStatus: 'success' | 'failed' = 'success';
          const adapter = this.adapters.get(toolId);
          try {
            if (adapter) {
              const result = await adapter.execute(toolInput, {
                projectId,
                runId: run.id,
                step: stepCount,
                toolCallId: toolCall.id,
              });
              output = result.output;

              // Persist attachments (e.g. RAG citations, SQL rows).
              if (result.attachments?.length) {
                for (const att of result.attachments) {
                  await this.agentRepo.recordAttachment({
                    runId: run.id,
                    projectId,
                    step: stepCount,
                    toolCallId: toolCall.id,
                    kind: att.kind,
                    content: att.content,
                  });
                }
              }

              // Emit citation SSE event when RAG results are returned.
              if (result.citations?.length) {
                writeSse(res, {
                  event: 'citation',
                  data: {
                    step: stepCount,
                    toolCallId: toolCall.id,
                    toolId,
                    citations: result.citations,
                  },
                });
              }
            } else {
              output = { stub: true, toolId, message: 'Tool adapter not implemented' };
            }
          } catch (err: unknown) {
            toolStatus = 'failed';
            output = {
              error: err instanceof Error ? err.message : String(err),
            };
          }

          const latencyMs = Date.now() - tcStart;

          const tc = await this.agentRepo.recordToolCall({
            runId: run.id,
            threadId,
            projectId,
            toolId,
            input: toolInput,
            output,
            status: toolStatus,
            latencyMs,
          });
          await this.agentRepo.recordPolicyEvent({
            runId: run.id,
            toolCallId: tc.id,
            projectId,
            decision: 'allow',
          });

          writeSse(res, {
            event: 'tool_end',
            data: {
              toolCallId: toolCall.id,
              toolId,
              status: toolStatus,
              output,
              latencyMs,
            },
          });

          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: JSON.stringify(output),
          });
        }
      }

      // A cancel that arrived during the last step wins too: the row keeps `cancelled`.
      if (cancelled || (await this.isCancelled(projectId, run.id))) {
        writeSse(res, { event: 'cancelled', data: { runId: run.id, stepCount } });
        return;
      }

      // Persist assistant reply to thread.
      if (threadId && finalContent !== null) {
        await this.agentRepo.addMessage({
          threadId,
          projectId,
          role: 'assistant',
          content: finalContent,
        });
      }

      const latencyMs = Date.now() - startMs;
      const finished = await this.creationRepo.finishRun(run.id, {
        status: 'completed',
        stepCount,
        latencyMs,
      });
      if (!finished) {
        writeSse(res, { event: 'cancelled', data: { runId: run.id, stepCount } });
        return;
      }

      await this.activity.append(projectId, {
        userId: userId ?? null,
        kind: ProjectActivityKind.AGENT_RUN_EXECUTED,
        title: `Agent "${agent.name}" run completed`,
        metadata: { runId: run.id, agentId, stepCount, latencyMs },
      });

      writeSse(res, {
        event: 'final',
        data: { content: finalContent, stepCount, latencyMs },
      });
    } catch (err: unknown) {
      const latencyMs = Date.now() - startMs;
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Run ${run.id} failed: ${errorMsg}`);

      await this.creationRepo.finishRun(run.id, {
        status: 'failed',
        stepCount,
        latencyMs,
        error: errorMsg.slice(0, 512),
      });

      writeSse(res, {
        event: 'error',
        data: { error: errorMsg, stepCount },
      });
    } finally {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }

  private async isCancelled(projectId: string, runId: string): Promise<boolean> {
    return (await this.creationRepo.getRun(projectId, runId))?.status === 'cancelled';
  }

  private resolveBaseUrl(
    provider: 'openai' | 'nebius-private' | 'ollama' | undefined,
  ): string | undefined {
    switch (provider) {
      case 'nebius-private':
        return process.env.NEBIUS_API_BASE_URL ?? undefined;
      case 'ollama':
        // `||`, not `??`: compose passes an unset variable through as "".
        return process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1';
      default:
        return undefined;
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
