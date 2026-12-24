import { BadRequestException, NotFoundException } from '@nestjs/common';
import { once } from 'events';
import { Writable } from 'stream';
import type { PrismaService } from '../../prisma/prisma.service';
import { isProjectHeld, projectDeactivated } from '../../common/project-hold';
import type { FunctionsGatewayService } from '../edge-functions/functions-gateway.service';

/**
 * invoke_function: one call through the public invocation path (`/functions/v1/<slug>`), in process, with the
 * project's own key. FunctionsGatewayService.handle runs exactly as for an HTTP caller: the four gates, the key
 * check, the function's auth mode, the month's quota, the per-project and pool caps, the call history. Nothing
 * here decides who may call what; it only builds the request and reads back a bounded answer.
 */

/** Largest request body the tool sends. */
export const MCP_INVOKE_MAX_BODY_BYTES = 256 * 1024;
/** Most bytes of the function's answer the tool reads back; the rest is discarded and the answer says so. */
export const MCP_INVOKE_MAX_RESPONSE_BYTES = 32 * 1024;
/** Request headers the caller may add, at most. */
export const MCP_INVOKE_MAX_HEADERS = 20;

/** Headers the tool sets itself or that carry a credential or a routing decision: never taken from the caller. */
const BLOCKED_HEADER =
  /^(authorization|apikey|cookie|host|content-length|transfer-encoding|connection|upgrade|te|trailer|keep-alive|expect|forwarded|origin|x-project-id|x-real-ip|proxy-.*|x-forwarded-.*|x-bf-.*|access-control-request-.*)$/i;
/** Response headers worth showing an agent; everything else the function set is left out. */
const SHOWN_RESPONSE_HEADERS = ['content-type', 'location', 'retry-after', 'x-bf-invocation-id', 'x-bf-cold-start', 'sb-error-code'];
const TEXT_TYPE = /^(text\/|application\/(json|[a-z0-9.+-]*\+json|xml|[a-z0-9.+-]*\+xml|javascript|x-www-form-urlencoded|x-ndjson)\b)|charset=/i;
const SUBPATH_RE = /^(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/;

export interface McpInvokeRequest {
  projectId: string;
  slug: string;
  key: 'anon' | 'service';
  method: string;
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface McpInvokeResult {
  status: number;
  headers: Record<string, string>;
  /** Set when the platform answered instead of the function (relay error): its code. */
  relayError: string | null;
  bodyBytes: number;
  truncated: boolean;
  /** Parsed JSON when the answer is complete JSON, else text; null for a binary answer. */
  body: unknown;
}

/** A response the gateway can write and pipe into; it keeps the first `cap` bytes and discards the rest. */
export class CaptureResponse extends Writable {
  statusCode = 200;
  headersSent = false;
  bytes = 0;
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  private readonly headerMap = new Map<string, string | string[]>();

  constructor(private readonly cap: number) {
    super();
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }
  setHeader(name: string, value: string | number | string[]): this {
    this.headerMap.set(name.toLowerCase(), Array.isArray(value) ? value.map(String) : String(value));
    return this;
  }
  getHeader(name: string): string | string[] | undefined {
    return this.headerMap.get(name.toLowerCase());
  }
  removeHeader(name: string): void {
    this.headerMap.delete(name.toLowerCase());
  }
  flushHeaders(): void {
    this.headersSent = true;
  }
  header(name: string): string | undefined {
    const v = this.headerMap.get(name.toLowerCase());
    return Array.isArray(v) ? v.join(', ') : v;
  }

  override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (err?: Error | null) => void): void {
    this.headersSent = true;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.bytes += buf.length;
    if (this.kept < this.cap) {
      const part = buf.subarray(0, this.cap - this.kept);
      this.chunks.push(part);
      this.kept += part.length;
    }
    cb();
  }

  body(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

/** The request body as bytes and its default content type; refused past MCP_INVOKE_MAX_BODY_BYTES. */
export function encodeInvokeBody(body: unknown): { bytes: Buffer | null; type: string | null } {
  if (body === undefined) return { bytes: null, type: null };
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body), 'utf8');
  if (bytes.length > MCP_INVOKE_MAX_BODY_BYTES) {
    throw new BadRequestException(`The request body is ${bytes.length} bytes; invoke_function sends at most ${MCP_INVOKE_MAX_BODY_BYTES}.`);
  }
  return { bytes, type: typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json' };
}

/** The caller's extra headers, minus anything that carries a credential or decides routing. */
export function callerHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(raw ?? {});
  if (entries.length > MCP_INVOKE_MAX_HEADERS) throw new BadRequestException(`At most ${MCP_INVOKE_MAX_HEADERS} headers.`);
  for (const [name, value] of entries) {
    const k = name.toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(k)) throw new BadRequestException(`"${name.slice(0, 64)}" is not a header name.`);
    if (BLOCKED_HEADER.test(k)) throw new BadRequestException(`The ${k} header is set by the platform and cannot be sent.`);
    if (typeof value !== 'string' || value.length > 1024 || /[\r\n\0]/.test(value)) {
      throw new BadRequestException(`The ${k} header value must be one line of at most 1024 characters.`);
    }
    out[k] = value;
  }
  return out;
}

/** `?a=1&b=2` from a flat record, or ''. */
function searchOf(query: Record<string, string> | undefined): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) params.append(k, String(v));
  params.delete('apikey');
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Every occurrence of the project's keys in a text, replaced: a function that echoes its environment shows nothing. */
export function redactKeys(text: string, keys: Array<string | null | undefined>): string {
  let out = text;
  for (const k of keys) if (k && k.length >= 16) out = out.split(k).join('[redacted project key]');
  return out;
}

export async function invokeThroughGateway(
  gateway: FunctionsGatewayService,
  prisma: PrismaService,
  input: McpInvokeRequest,
): Promise<McpInvokeResult> {
  const path = input.path ?? '';
  if (path && (!SUBPATH_RE.test(path) || path.length > 512 || /(^|\/)\.\.?(\/|$)/.test(path))) {
    throw new BadRequestException('path must be a sub-path such as "/items/42", without "." or ".." segments.');
  }
  const { bytes, type } = encodeInvokeBody(input.body);
  if (bytes && (input.method === 'GET' || input.method === 'HEAD')) throw new BadRequestException(`A ${input.method} call has no body.`);
  const extra = callerHeaders(input.headers);

  const project = await prisma.project.findFirst({
    where: { id: input.projectId, status: { not: 'DELETED' } },
    select: { anonKey: true, serviceKey: true, status: true, deactivatedAt: true },
  });
  if (!project) throw new NotFoundException('Project not found');
  // The call goes out with the project's own key and would open it; a person's session never does that by itself.
  if (isProjectHeld(project)) throw projectDeactivated();
  const key = input.key === 'service' ? project.serviceKey : project.anonKey;

  const res = new CaptureResponse(MCP_INVOKE_MAX_RESPONSE_BYTES);
  const headers: Record<string, string> = {
    ...extra,
    apikey: key,
    ...(bytes ? { 'content-type': extra['content-type'] ?? type!, 'content-length': String(bytes.length) } : {}),
  };
  const url = `/functions/v1/${encodeURIComponent(input.slug)}${path}${searchOf(input.query)}`;
  const req: any = {
    method: input.method,
    url,
    originalUrl: url,
    headers,
    query: {},
    body: bytes ?? undefined,
    readableEnded: true,
    protocol: 'https',
    ip: undefined,
    res,
  };

  await gateway.handle(req, res, input.slug, path);
  if (!res.writableFinished && !res.destroyed) {
    await Promise.race([once(res, 'finish'), new Promise((r) => setTimeout(r, 1000).unref?.())]).catch(() => undefined);
  }

  const shown: Record<string, string> = {};
  for (const h of SHOWN_RESPONSE_HEADERS) {
    const v = res.header(h);
    if (v !== undefined) shown[h] = redactKeys(v, [project.anonKey, project.serviceKey]).slice(0, 512);
  }
  const relayed = res.header('x-bf-relay-error') === 'true';
  const raw = res.body();
  const truncated = res.bytes > raw.length;
  const contentType = res.header('content-type') ?? '';
  let body: unknown = null;
  if (raw.length > 0 && (TEXT_TYPE.test(contentType) || !contentType)) {
    const text = redactKeys(raw.toString('utf8'), [project.anonKey, project.serviceKey]);
    body = text;
    if (!truncated && /json/i.test(contentType)) {
      try {
        body = JSON.parse(text);
      } catch {
        /* keep the text */
      }
    }
  }
  let relayError: string | null = null;
  if (relayed) {
    const code = (body as { code?: unknown } | null)?.code;
    relayError = typeof code === 'string' ? code : 'relay_error';
  }
  return { status: res.statusCode, headers: shown, relayError, bodyBytes: res.bytes, truncated, body };
}
