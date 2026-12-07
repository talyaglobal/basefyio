import {
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { FlowsService } from './flows.service';

/**
 * Public webhook ingress.
 *
 * External systems (GitHub, Stripe, custom scripts) POST to
 *   POST /webhooks/flows/:flowId
 * with the body signed using the flow's per-flow HMAC-SHA256 secret:
 *
 *   x-basefyio-webhook-signature: t=<unix seconds>,v1=<hex of HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * The timestamp must be within the tolerance window (300 s by default) and each signed request
 * is accepted once (#316). The older body-only header is still accepted, deprecated:
 *
 *   x-basefyio-signature: sha256=<hex of HMAC-SHA256(secret, raw body)>
 *
 * No API key or JWT is required — authentication is the HMAC signature.
 * The raw request body is used for signature verification; it must not be
 * transformed before it reaches this handler.
 *
 * Returns 202 on successful enqueue. 401 on missing/bad signature, 404 on
 * unknown flow, 400 on disabled or wrong trigger type. All error shapes go
 * through the global NestJS exception filter, keeping responses consistent.
 */
@Controller('webhooks/flows')
export class FlowWebhookController {
  constructor(private readonly flows: FlowsService) {}

  @Post(':flowId')
  @HttpCode(202)
  async receive(
    @Param('flowId') flowId: string,
    @Headers('x-basefyio-signature') signature: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-basefyio-webhook-signature') timestamped?: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<Record<string, unknown>> {
    if (!signature && !timestamped) {
      throw new UnauthorizedException(
        'Missing x-basefyio-webhook-signature header (t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">)',
      );
    }
    if (!timestamped) {
      // The body-only signature can be replayed; it keeps working during the deprecation period (#316).
      res?.setHeader('Deprecation', 'true');
      res?.setHeader(
        'Warning',
        '299 - "x-basefyio-signature is deprecated: sign with x-basefyio-webhook-signature (t=...,v1=...)"',
      );
    }

    // NestJS wires rawBody when `rawBody: true` is set on NestFactory.create().
    // Fall back to JSON-stringified body if the raw buffer is unavailable.
    const rawBody: Buffer =
      req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? ''), 'utf8');

    // The parsed request body is forwarded as the flow run's input.
    const input: unknown = req.body ?? null;

    return this.flows.triggerViaWebhook(flowId, rawBody, { timestamped, legacy: signature }, input);
  }
}

