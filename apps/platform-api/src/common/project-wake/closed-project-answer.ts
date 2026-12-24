import { HttpException } from '@nestjs/common';
import { ProjectActivatingException, ProjectHoldFields } from '../project-hold';
import type { ProjectWakeService, WakeOutcome, WakeSource } from './project-wake.service';

/** Set on a request whose project stayed closed: it got no service, so the usage middleware does not count it. */
export interface MaybeRefusedRequest {
  projectStayedClosed?: boolean;
}

/**
 * ProjectWakeService.ensureOpen for an HTTP request: a refusal marks the request for the usage
 * middleware and, when the project is not ready yet, says when to come back in a header every error
 * dialect (REST, auth, storage, functions) sends along.
 */
export async function ensureOpenForRequest(
  wake: ProjectWakeService,
  request: any,
  project: ProjectHoldFields & { id: string; keycloakRealm?: string },
  source: WakeSource,
): Promise<WakeOutcome> {
  try {
    const outcome = await wake.ensureOpen(project, source);
    if (outcome === 'gone') (request as MaybeRefusedRequest).projectStayedClosed = true;
    return outcome;
  } catch (err) {
    (request as MaybeRefusedRequest).projectStayedClosed = true;
    if (err instanceof ProjectActivatingException) sayWhenToRetry(request?.res, err);
    throw err;
  }
}

function sayWhenToRetry(res: any, err: HttpException): void {
  const seconds = (err.getResponse() as { details?: { retryAfterSeconds?: number } }).details?.retryAfterSeconds;
  if (seconds && typeof res?.setHeader === 'function' && !res.headersSent) res.setHeader('Retry-After', String(seconds));
}
