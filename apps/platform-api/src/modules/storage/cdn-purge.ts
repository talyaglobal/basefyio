import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Public bucket files are cached at the edge for STORAGE_PUBLIC_CACHE_SECONDS. When a file is
 * replaced, moved or deleted the old copy would keep being served until that time ends, so the
 * write also asks Cloudflare to drop the cached copy of the standard link
 * (`<cdn>/api/projects/<id>/storage/buckets/<bucket>/objects/download?path=…&apikey=<anon key>`,
 * the exact form `getPublicUrl()` of the SDK produces).
 *
 * Off unless STORAGE_CDN_URL, CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID are all set. Best effort:
 * a failed purge is logged and never fails the write; the short cache time is the backstop. Folder
 * prefixes and `render` (image transform) links are not purged and expire with their cache time.
 */
export function pathsTouchedByWrite(
  req: { query?: Record<string, unknown>; body?: Record<string, unknown> },
  result: unknown,
): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string' && v && !v.endsWith('/')) out.add(v.replace(/^\/+/, ''));
  };
  const addList = (v: unknown) => Array.isArray(v) && v.forEach(add);
  const body = (req.body ?? {}) as Record<string, unknown>;
  add(req.query?.path);
  add(body.path);
  addList(body.paths);
  addList(body.sources);
  add(body.source);
  add(body.destination);
  add(body.from);
  add(body.to);
  if (Array.isArray(body.sources) && typeof body.destFolder === 'string') {
    const folder = body.destFolder.replace(/^\/+|\/+$/g, '');
    for (const s of body.sources) {
      if (typeof s === 'string' && s && !s.endsWith('/')) {
        const base = s.split('/').pop() as string;
        out.add(folder ? `${folder}/${base}` : base);
      }
    }
  }
  if (result && typeof result === 'object') add((result as { name?: unknown }).name);
  return [...out].slice(0, 100);
}

@Injectable()
export class CdnPurgeService {
  private readonly log = new Logger(CdnPurgeService.name);

  constructor(private readonly prisma: PrismaService) {}

  private settings() {
    const cdn = (process.env.STORAGE_CDN_URL ?? '').replace(/\/+$/, '');
    const token = process.env.CLOUDFLARE_API_TOKEN ?? '';
    const zone = process.env.CLOUDFLARE_ZONE_ID ?? '';
    return cdn && token && zone ? { cdn, token, zone } : null;
  }

  enabled(): boolean {
    return this.settings() !== null;
  }

  async purge(projectId: string, bucketName: string, paths: string[]): Promise<void> {
    const s = this.settings();
    if (!s || paths.length === 0) return;
    try {
      const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { anonKey: true } });
      if (!project?.anonKey) return;
      const base = `${s.cdn}/api/projects/${projectId}/storage/buckets/${encodeURIComponent(bucketName)}/objects/download`;
      const urls = [...new Set(paths)].map(
        (p) => `${base}?path=${encodeURIComponent(p)}&apikey=${encodeURIComponent(project.anonKey)}`,
      );
      for (let i = 0; i < urls.length; i += 30) {
        const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${s.zone}/purge_cache`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: urls.slice(i, i + 30) }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) this.log.warn(`CDN purge answered ${res.status} for project ${projectId}`);
      }
    } catch (err) {
      this.log.warn(`CDN purge failed for project ${projectId}: ${(err as Error).message}`);
    }
  }
}

/** After a successful write to a bucket's objects, drop their cached public copies. */
@Injectable()
export class CdnPurgeInterceptor implements NestInterceptor {
  constructor(private readonly purger: CdnPurgeService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (!this.purger.enabled() || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next.handle();
    return next.handle().pipe(
      tap((result) => {
        const { projectId, bucketName } = req.params ?? {};
        if (!projectId || !bucketName) return;
        const paths = pathsTouchedByWrite(req, result);
        if (paths.length) void this.purger.purge(projectId, bucketName, paths);
      }),
    );
  }
}
