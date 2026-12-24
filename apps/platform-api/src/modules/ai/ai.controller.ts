import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { isLocale } from '@basefyio/i18n';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { AiContext, AiService, ChatMessage } from './ai.service';
import { AiSqlValidatorService } from './ai-sql-validator.service';
import { redactSecrets } from './ai-provider';
import { codeBeside, sqlCheckCode } from '../../common/text-codes/screen-text-codes';

interface ChatBody {
  message: string;
  history?: ChatMessage[];
  context?: AiContext;
}

/** Longest message a chat accepts; the prompt is capped by the model anyway. */
const MAX_MESSAGE = 20_000;

/** The parts of a chat request that may reach the prompt; both chat routes read the body here. */
function readChatBody(body: ChatBody | undefined): { message: string; history: ChatMessage[]; context: AiContext } {
  const message = body?.message;
  if (typeof message !== 'string' || !message.trim()) throw new BadRequestException('message is required');
  if (message.length > MAX_MESSAGE) throw new BadRequestException('message is too long');
  const history = Array.isArray(body?.history)
    ? body.history.filter(
        (m): m is ChatMessage => !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
      )
    : [];
  const { locale, ...context }: AiContext = body?.context && typeof body.context === 'object' ? body.context : {};
  // Only a language of the interface reaches the prompt; anything else is as if nothing was sent.
  return { message, history, context: isLocale(locale) ? { ...context, locale } : context };
}

@Controller('ai')
@UseGuards(JwtAuthGuard)
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly validator: AiSqlValidatorService,
    @Optional() private readonly flags?: FeatureFlagsService,
  ) {}

  /**
   * Whether the assistant answers here (plan, platform key, the project's own key),
   * asked by the panel before the first message so a restriction shows up front.
   */
  @Get('availability')
  availability(@CurrentUser() user: JwtPayload, @Query('projectId') projectId?: string) {
    return this.aiService.availability(user.sub, projectId || undefined);
  }

  @Post('chat')
  chat(@CurrentUser() user: JwtPayload, @Body() body: ChatBody) {
    const { message, history, context } = readChatBody(body);
    return this.aiService.chat(user.sub, message, history, context);
  }

  /**
   * The same chat, streamed as server-sent events (#161, behind ai_panel_v2).
   *
   * Every check of POST /ai/chat runs first and is awaited before the first
   * byte: the plan gate still answers 403 with its message, a bad body 400,
   * the flag being off 404 (the dashboard then falls back to POST /ai/chat).
   * After that the body is `data: {"type":"delta","text":…}` events, then
   * one `done`, `aborted` or `error`. Closing the connection (Stop in the
   * panel) aborts the upstream OpenAI request.
   */
  @Post('chat/stream')
  async chatStream(
    @CurrentUser() user: JwtPayload,
    @Body() body: ChatBody,
    @Res() res: Response,
  ) {
    if (!this.flags || !(await this.flags.isEnabled('ai_panel_v2', user.sub))) {
      throw new NotFoundException('Cannot POST /api/ai/chat/stream');
    }
    const { message, history, context } = readChatBody(body);
    const prepared = await this.aiService.prepareChat(user.sub, message, history, context);

    const abort = new AbortController();
    // 'close' fires when the response finished or the client went away; only the latter is an abort.
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': stream open\n\n');

    try {
      for await (const event of this.aiService.streamPrepared(prepared, abort.signal)) {
        if (abort.signal.aborted || res.destroyed) break;
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    } catch (err: any) {
      // streamPrepared does not throw; this is the belt to its braces.
      if (!res.destroyed) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: `Error: ${redactSecrets(err?.message ?? 'stream failed')}` })}\n\n`);
      }
    } finally {
      res.off('close', onClose);
      if (!res.writableEnded) res.end();
    }
  }

  /**
   * Check SQL the assistant proposed without running it. The project must be
   * one the caller's team owns (withProjectDb checks it); nothing persists.
   */
  @Post('validate-sql')
  async validateSql(
    @CurrentUser() user: JwtPayload,
    @Body() body: { projectId?: string; sql?: string; precedingSql?: string },
  ) {
    if (!body?.projectId || typeof body.projectId !== 'string') {
      throw new BadRequestException('projectId is required');
    }
    if (typeof body.sql !== 'string') throw new BadRequestException('sql must be a string');
    const preceding = typeof body.precedingSql === 'string' ? body.precedingSql.slice(0, 20_000) : undefined;
    const result = await this.validator.validate(body.projectId, user.sub, body.sql, preceding);
    return { ...result, ...codeBeside('messageCode', sqlCheckCode, result.message) };
  }
}
