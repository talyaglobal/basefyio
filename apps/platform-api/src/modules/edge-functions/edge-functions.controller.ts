import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { EdgeFunctionsService } from './edge-functions.service';
import { ARCHIVE_LIMITS } from './edge-functions.constants';

/**
 * Deployed code runs with the project's service key and every function secret, so a token that can put
 * code into a function, change who may call it, or switch the version that runs must also hold the right
 * to the project's credentials (`secrets:write`). `functions:write` alone can only rename or delete.
 */
const RUNS_CODE_SCOPES = ['functions:write', 'secrets:write'] as const;

/** Media types a deploy body may carry; the gzip magic bytes are checked as well. */
const ARCHIVE_TYPES = /^application\/(gzip|x-gzip|x-tar\+gzip|x-compressed-tar|octet-stream)$/i;

/**
 * Read a request body that no body parser consumed (a deploy archive), refusing past `max` bytes.
 * The JSON and form parsers only take their own media types, so a gzip body arrives here untouched.
 */
export async function readArchiveBody(req: any, max: number = ARCHIVE_LIMITS.maxPackedBytes): Promise<Buffer> {
  const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim();
  if (!ARCHIVE_TYPES.test(type)) {
    throw new HttpException(
      { statusCode: 415, code: 'ARCHIVE_MEDIA_TYPE', message: 'Send the function as a .tar.gz body with Content-Type: application/gzip.' },
      415,
    );
  }
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > max) {
    throw new HttpException({ statusCode: 413, code: 'ARCHIVE_TOO_LARGE', message: `The archive is larger than ${max} bytes.`, details: { max } }, 413);
  }
  if (Buffer.isBuffer(req.body)) return req.body.length > max ? tooLarge(max) : req.body;
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (err: unknown, value?: Buffer) => {
      if (done) return;
      done = true;
      req.off?.('data', onData);
      req.off?.('end', onEnd);
      req.off?.('error', onError);
      if (err) {
        req.resume?.(); // drain and discard the rest; the arrival bound ends a slow sender
        reject(err);
      } else resolve(value as Buffer);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        finish(new HttpException({ statusCode: 413, code: 'ARCHIVE_TOO_LARGE', message: `The archive is larger than ${max} bytes.`, details: { max } }, 413));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks));
    const onError = (err: unknown) => finish(err);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

/** Whether a request came with a platform token or a dashboard session (audit rows). */
export function viaOf(req: any): 'session' | 'token' {
  return req?.platformToken ? 'token' : 'session';
}

function tooLarge(max: number): never {
  throw new HttpException({ statusCode: 413, code: 'ARCHIVE_TOO_LARGE', message: `The archive is larger than ${max} bytes.`, details: { max } }, 413);
}

/**
 * Functions control plane (Stage 1). Every route is closed until the four gates are open
 * (EdgeFunctionsGatesService): 404 while the server switch or the kill flag is off, 403 while the
 * project switch or the plan is. `capability` is the exception the dashboard reads to hide the screens.
 */
@Controller('projects/:projectId/functions')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class EdgeFunctionsController {
  constructor(private readonly functions: EdgeFunctionsService) {}

  @Scopes('functions:read')
  @Get('capability')
  capability(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.functions.capability(projectId, user?.sub);
  }

  @Scopes('functions:read')
  @Get()
  list(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.functions.list(projectId, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Post()
  create(
    @Param('projectId') projectId: string,
    @Body() body: { slug?: unknown; name?: unknown; authMode?: unknown },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.functions.create(projectId, body ?? {}, user?.sub);
  }

  @Scopes('functions:read')
  @Get(':slug')
  get(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.functions.get(projectId, slug, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Patch(':slug')
  update(
    @Param('projectId') projectId: string,
    @Param('slug') slug: string,
    @Body() body: { name?: unknown; authMode?: unknown; enabled?: unknown; cors?: unknown; rateLimit?: unknown; redirectSchemes?: unknown },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.functions.update(projectId, slug, body ?? {}, user?.sub);
  }

  @Scopes('functions:write')
  @Delete(':slug')
  remove(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.functions.remove(projectId, slug, user?.sub, viaOf(req));
  }

  /** Body: the .tar.gz of the function directory. Query: `activate=false`, `authMode`, `name`. */
  @Scopes(...RUNS_CODE_SCOPES)
  @Post(':slug/deploy')
  async deploy(
    @Param('projectId') projectId: string,
    @Param('slug') slug: string,
    @Query('activate') activate: string | undefined,
    @Query('authMode') authMode: string | undefined,
    @Query('name') name: string | undefined,
    @Req() req: any,
    @CurrentUser() user: JwtPayload,
  ) {
    // Gates and access first, so a closed server never reads the body.
    await this.functions.assertCanDeploy(projectId, user?.sub);
    // One deploy per project at a time, within an hourly budget (R11.3).
    const release = await this.functions.acquireDeploySlot(projectId);
    try {
      const archive = await readArchiveBody(req);
      return await this.functions.deploy(projectId, slug, archive, { activate: activate !== 'false', authMode, name }, user?.sub, viaOf(req));
    } finally {
      await release();
    }
  }

  @Scopes('functions:read')
  @Get(':slug/versions')
  versions(@Param('projectId') projectId: string, @Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.functions.versions(projectId, slug, user?.sub);
  }

  @Scopes(...RUNS_CODE_SCOPES)
  @Post(':slug/versions/:version/activate')
  activate(
    @Param('projectId') projectId: string,
    @Param('slug') slug: string,
    @Param('version') version: string,
    @CurrentUser() user: JwtPayload,
    @Req() req: any,
  ) {
    return this.functions.activate(projectId, slug, version, user?.sub, viaOf(req));
  }
}
