import { All, Controller, Get, Param, Post, Req, Res, UnauthorizedException, BadRequestException, HttpCode } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FunctionsGatewayService } from './functions-gateway.service';
import { FunctionInvocationsService } from './function-invocations.service';
import { FunctionsRootService } from './functions-root.service';
import { sha256Hex, verifyRequest } from '../../common/net/fn-wire';

/** `/functions/v1/<slug>[/sub...]` in every form the path rewrite produces. */
const INVOKE_PATH = /^(?:\/api)?\/functions\/v1\/([^/?]+)(\/[^?]*)?/;

/**
 * The public invocation path of Functions (client contract v1). No guard here on purpose: the auth mode
 * of the function decides (`key`, `user` or `public`), so the gateway service runs the key check itself.
 * Never behind DataApiGuard (R4). Bodies bypass the JSON and form parsers (supabase-paths.middleware.ts).
 */
@Controller('functions/v1')
export class FunctionsGatewayController {
  constructor(private readonly gateway: FunctionsGatewayService) {}

  /**
   * State of an asynchronous call (Stage 16). Declared first so it wins over `:slug/*`; `_invocations` can never be a
   * function name (names start with a letter or digit).
   */
  @Get('_invocations/:id')
  invocationStatus(@Req() req: any, @Res() res: any, @Param('id') id: string) {
    return this.gateway.asyncStatus(req, res, id);
  }

  @All(':slug')
  root(@Req() req: any, @Res() res: any) {
    return this.dispatch(req, res);
  }

  @All(':slug/*')
  sub(@Req() req: any, @Res() res: any) {
    return this.dispatch(req, res);
  }

  private dispatch(req: any, res: any) {
    const m = INVOKE_PATH.exec(String(req.url ?? ''));
    return this.gateway.handle(req, res, m ? decodeSafe(m[1]) : '', m?.[2] ?? '');
  }
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
}

/**
 * Log batches from the function router: HMAC-signed with the router key (fn-wire.ts), body hash checked
 * against the raw bytes. Not reachable with any user credential.
 */
@Controller('internal/functions')
export class FunctionsIngestController {
  constructor(
    private readonly config: ConfigService,
    private readonly invocations: FunctionInvocationsService,
  ) {}

  @Post('ingest')
  @HttpCode(202)
  async ingest(@Req() req: any) {
    const key = this.config.get<string>('edgeFunctions.routerKey') ?? '';
    if (!key || key.length < 16 || this.config.get<boolean>('edgeFunctions.enabled') !== true) throw new UnauthorizedException();
    const path = String(req.originalUrl ?? req.url ?? '');
    const v = verifyRequest(key, 'POST', path, req.headers ?? {});
    const raw: Buffer | undefined = req.rawBody;
    if (!v.ok || !raw || v.bodyHash !== sha256Hex(raw)) throw new UnauthorizedException();
    if (!req.body || typeof req.body !== 'object') throw new BadRequestException('JSON body required');
    return this.invocations.ingest(req.body);
  }
}

/**
 * Host reports from the egress proxy (fn-egress, FN_EGRESS_REPORT_URL): HMAC-signed with the egress key (fn-wire.ts),
 * body hash checked against the raw bytes. Not reachable with any user credential.
 */
@Controller('internal/functions')
export class FunctionsEgressReportController {
  constructor(
    private readonly config: ConfigService,
    private readonly root: FunctionsRootService,
  ) {}

  @Post('egress')
  @HttpCode(202)
  async report(@Req() req: any) {
    const key = this.config.get<string>('edgeFunctions.egressKey') ?? '';
    if (!key || key.length < 16 || this.config.get<boolean>('edgeFunctions.enabled') !== true) throw new UnauthorizedException();
    const path = String(req.originalUrl ?? req.url ?? '');
    const v = verifyRequest(key, 'POST', path, req.headers ?? {});
    const raw: Buffer | undefined = req.rawBody;
    if (!v.ok || !raw || v.bodyHash !== sha256Hex(raw)) throw new UnauthorizedException();
    if (!req.body || typeof req.body !== 'object') throw new BadRequestException('JSON body required');
    return this.root.recordEgress(req.body);
  }
}
