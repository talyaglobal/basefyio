import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Observable, tap } from 'rxjs';
import { RealtimeStreamService } from './realtime-stream.service';
import { liveChangeFor } from './live-change';

const THROTTLE_MS = 400;

/**
 * After every successful dashboard write, tell the open dashboards which area changed
 * (project:<id>, team:<id> or the user's own channel). Reaches other replicas through the
 * same bridge as every other realtime event. Never blocks or fails the request.
 */
@Injectable()
export class LiveChangeInterceptor implements NestInterceptor {
  private readonly stream = new RealtimeStreamService();
  private readonly last = new Map<string, number>();

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    if (process.env.KB_REALTIME_DISABLE === '1') return next.handle();
    const req = context.switchToHttp().getRequest();
    const change = liveChangeFor(req.method ?? '', req.originalUrl ?? req.url ?? '');
    if (!change) return next.handle();
    return next.handle().pipe(
      tap({
        next: () => {
          try {
            this.emit(change, req.user?.sub as string | undefined);
          } catch {
            /* a notification must never fail the write */
          }
        },
      }),
    );
  }

  private emit(change: NonNullable<ReturnType<typeof liveChangeFor>>, userId?: string) {
    const channel = change.scope === 'user' ? `user:${userId ?? ''}` : `${change.scope}:${change.id}`;
    if (change.scope === 'user' && !userId) return;
    const key = `${channel}|${change.area}`;
    const now = Date.now();
    if (now - (this.last.get(key) ?? 0) < THROTTLE_MS) return;
    this.last.set(key, now);
    if (this.last.size > 5000) for (const [k, t] of this.last) if (now - t > 5000) this.last.delete(k);

    const base = {
      eventId: randomUUID(),
      traceId: randomUUID(),
      emittedAt: new Date().toISOString(),
      feature: 'realtime_phase1' as const,
      action: 'updated' as const,
      actorUserId: userId,
      payload: { area: change.area, kind: `${change.area}.changed` },
    };
    if (change.scope === 'project') {
      this.stream.publish({ ...base, entityType: 'project_change', entityId: change.id, projectId: change.id });
    } else if (change.scope === 'team') {
      this.stream.publish({ ...base, entityType: 'team_change', entityId: change.id, teamId: change.id });
    } else {
      this.stream.publish({ ...base, entityType: 'user_change', entityId: userId as string, userIds: [userId as string] });
    }
  }
}
