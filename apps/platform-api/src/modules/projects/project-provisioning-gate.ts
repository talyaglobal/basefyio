import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service';
import { isSetupStatus } from './project-provisioning-state';

/**
 * Async create (#331): while a project is PROVISIONING or FAILED it has no database, realm or
 * keys yet. Every project route answers 409 with a clear code instead of failing half way with
 * a 500; only the routes that show, retry or delete the setup stay open.
 */

/** Routes that serve a project during its setup (path relative to `/projects/:id`). */
const OPEN_DURING_SETUP: Array<[method: string, rest: RegExp]> = [
  ['GET', /^$/],
  ['GET', /^\/provisioning$/],
  ['POST', /^\/provisioning\/retry$/],
  ['DELETE', /^$/],
  ['GET', /^\/activity$/],
];

const PROJECT_PATH = /\/projects\/([0-9a-fA-F-]{36})(\/[^?]*)?(?:\?.*)?$/;

/** The project a request targets: the `projectId` param, else a `/projects/:id/...` path. */
export function targetProjectId(params: Record<string, unknown> | undefined, path: string): string | null {
  const fromParam = params?.projectId;
  if (typeof fromParam === 'string' && fromParam) return fromParam;
  const m = PROJECT_PATH.exec(path);
  return m ? m[1] : null;
}

export function isOpenDuringSetup(method: string, path: string): boolean {
  const m = PROJECT_PATH.exec(path);
  if (!m) return false;
  const rest = (m[2] ?? '').replace(/\/+$/, '');
  return OPEN_DURING_SETUP.some(([verb, re]) => verb === method.toUpperCase() && re.test(rest));
}

/** Null when the request may go on; otherwise the 409 body. Pure. */
export function provisioningGateRefusal(
  status: string | null | undefined,
  method: string,
  path: string,
): { code: string; message: string; details?: { action: string } } | null {
  if (!isSetupStatus(status)) return null;
  if (isOpenDuringSetup(method, path)) return null;
  return status === 'PROVISIONING'
    ? { code: 'PROJECT_PROVISIONING', message: 'The project is still being set up. Try again when it is ready.', details: { action: 'use' } }
    : {
        code: 'PROJECT_PROVISIONING_FAILED',
        message: 'The project setup failed. Retry the setup or delete the project.',
      };
}

const READY_TTL_MS = 5 * 60_000;
const CACHE_MAX = 20_000;

@Injectable()
export class ProjectProvisioningGateInterceptor implements NestInterceptor {
  /**
   * Projects known to be past their setup. A project never goes back to PROVISIONING once
   * ACTIVE (a retry starts from FAILED), so "ready" can be cached; a setup status never is.
   */
  private readonly ready = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest();
    const path: string = request?.originalUrl ?? request?.url ?? request?.path ?? '';
    const projectId = targetProjectId(request?.params, path);
    if (!projectId) return next.handle();

    const now = Date.now();
    const until = this.ready.get(projectId);
    if (until && until > now) return next.handle();

    let status: string | null = null;
    try {
      const row = await this.prisma.project.findUnique({ where: { id: projectId }, select: { status: true } });
      status = row?.status ?? null;
    } catch {
      // A database hiccup never blocks a request here; the route answers as it would anyway.
      return next.handle();
    }
    const refusal = provisioningGateRefusal(status, request?.method ?? 'GET', path);
    if (refusal) throw new ConflictException(refusal);
    if (status && !isSetupStatus(status)) {
      if (this.ready.size >= CACHE_MAX) this.ready.clear();
      this.ready.set(projectId, now + READY_TTL_MS);
    }
    return next.handle();
  }
}
