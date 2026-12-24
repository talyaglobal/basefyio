import {
  BadRequestException,
  Query,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { DataImportService } from './data-import.service';
import { StartImportDto } from './dto/start-import.dto';
import { isImportEncoding, type ImportEncoding } from './lib/text-decoding';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';
import { streamJobEvents } from '../../common/utils/job-event-stream';
import { sendStream } from '../../common/utils/send-stream';
import { coded } from '../../common/errors/coded';
import { TextCodesInterceptor } from '../../common/text-codes/text-codes.interceptor';

/** 'auto' unless the caller named a supported character set. */
function parseEncoding(raw: string | undefined): ImportEncoding | 'auto' {
  if (!raw || raw === 'auto') return 'auto';
  if (isImportEncoding(raw)) return raw;
  throw new BadRequestException(
    coded('IMPORT_ENCODING_UNSUPPORTED', `Unsupported encoding "${raw}". Use auto, utf-8, utf-16le, utf-16be, windows-1254, windows-1252 or iso-8859-9.`, { encoding: raw }),
  );
}

/**
 * HTTP surface for the generic CSV/XLSX/JSON → table import.
 *
 *   1. POST /:projectId/data-imports/inspect  — upload + preview + infer schema
 *   2. POST /:projectId/data-imports/jobs      — start the worker
 *   3. GET  /:projectId/data-imports/jobs/:jobId/status   — poll
 *   4. GET  /:projectId/data-imports/jobs/:jobId/events   — SSE stream
 *   5. POST /:projectId/data-imports/jobs/:jobId/cancel   — best-effort cancel
 *   6. GET  /:projectId/data-imports/jobs/:jobId/errors   — bad-rows CSV download
 *
 * Auth: JWT only. Service-role API key intentionally NOT supported here
 * because creating tables / mutating schema is a privileged operator action,
 * not a runtime app concern.
 */
@Controller('projects/:projectId/data-imports')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class DataImportController {
  constructor(private readonly service: DataImportService) {}

  @Scopes('data:write')
  @Post('inspect')
  @UseInterceptors(FileInterceptor('file', { storage: undefined, limits: { fileSize: 100 * 1024 * 1024, files: 1 } }), TextCodesInterceptor)
  async inspect(
    @Param('projectId') projectId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query('firstRowIsHeader') firstRowIsHeader: string | undefined,
    @Query('encoding') encoding: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!file) throw new BadRequestException(coded('IMPORT_FILE_MISSING', 'Missing file'));
    // Default true; only explicit "false" / "0" turns it off so a stray
    // query param doesn't silently change behaviour.
    const hasHeader =
      firstRowIsHeader === undefined
        ? true
        : !['false', '0', 'no'].includes(firstRowIsHeader.toLowerCase());
    return this.service.inspect(
      projectId,
      user.sub,
      {
        buffer: file.buffer,
        originalname: file.originalname,
        mimetype: file.mimetype,
      },
      hasHeader,
      parseEncoding(encoding),
    );
  }

  /**
   * Mint a presigned PUT URL so the browser can upload large CSV/XLSX files
   * directly to MinIO. Avoids hitting reverse-proxy body limits and Multer's
   * memory buffering when the upload is multi-hundred-MB.
   */
  @Scopes('data:write')
  @Post('presign')
  async presign(
    @Param('projectId') projectId: string,
    @Body() body: { filename: string },
    @CurrentUser() user: JwtPayload,
  ) {
    if (!body?.filename) {
      throw new BadRequestException('filename is required');
    }
    return this.service.presignUpload(projectId, user.sub, body.filename);
  }

  /**
   * Run inspect against a file that was already uploaded to MinIO via the
   * /presign flow. Body shape mirrors /inspect's response so the wizard can
   * use either code path interchangeably.
   */
  @Scopes('data:write')
  @Post('inspect-staged')
  @UseInterceptors(TextCodesInterceptor)
  async inspectStaged(
    @Param('projectId') projectId: string,
    @Body()
    body: { sourceKey: string; filename: string; firstRowIsHeader?: boolean; encoding?: string },
    @CurrentUser() user: JwtPayload,
  ) {
    if (!body?.sourceKey || !body?.filename) {
      throw new BadRequestException('sourceKey and filename are required');
    }
    return this.service.inspectStaged(
      projectId,
      user.sub,
      body.sourceKey,
      body.filename,
      body.firstRowIsHeader ?? true,
      parseEncoding(body.encoding),
    );
  }

  @Scopes('data:write')
  @PlanGate('db_write')
  @Post('jobs')
  async start(
    @Param('projectId') projectId: string,
    @Body() dto: StartImportDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.start(projectId, user.sub, dto);
  }

  @Scopes('data:read')
  @Get('jobs/:jobId/status')
  async status(
    @Param('projectId') projectId: string,
    @Param('jobId') jobId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.getJobStatus(projectId, user.sub, jobId);
  }

  /** Live progress of an import as Server-Sent Events. */
  @Scopes('data:read')
  @Get('jobs/:jobId/events')
  async events(
    @Param('projectId') projectId: string,
    @Param('jobId') jobId: string,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    // Authorize before opening the stream so a foreign job id is a plain 404.
    await this.service.getJobStatus(projectId, user.sub, jobId);
    streamJobEvents(res, {
      jobId,
      read: () => this.service.pollJobStatus(projectId, jobId),
      failedFallback: 'Import failed',
    });
  }

  @Scopes('data:write')
  @Post('jobs/:jobId/cancel')
  async cancel(
    @Param('projectId') projectId: string,
    @Param('jobId') jobId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.service.cancelJob(projectId, jobId, user.sub);
    return { ok: true };
  }

  @Scopes('data:read')
  @Get('jobs/:jobId/errors')
  async downloadErrors(
    @Param('projectId') projectId: string,
    @Param('jobId') jobId: string,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    const stream = await this.service.getErrorReportStream(projectId, user.sub, jobId);
    if (!stream) {
      res.status(404).json({ message: 'No error report available' });
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="import-${jobId}-errors.csv"`,
    );
    sendStream(res, stream);
  }
}
