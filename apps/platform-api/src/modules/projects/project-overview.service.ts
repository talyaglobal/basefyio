import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../../common/errors/coded';
import { activityCodes } from '../../common/text-codes/text-codes';
import { lastAdvisorScanKey, type LastAdvisorScan } from '../advisors/last-scan';
import { AUTO_BACKUP_DONE, AUTO_BACKUP_FAILED } from '../platform-alerts/platform-health.service';
import { RedisService } from '../redis/redis.service';
import { ProjectActivityKind } from './project-activity.service';
import { TRASH_RETENTION_MS, trashedDisplayName } from './project-trash-notice.service';

const DAY_MS = 86_400_000;
/** A failure nobody acted on for longer than this is history, not something to do now. */
export const FAILURE_WINDOW_DAYS = 7;
export const ACTIVITY_WINDOW_DAYS = 30;
const MAX_ACTIVITY = 50;
/** Past this many the answer says how many there are and lists these. */
export const MAX_ATTENTION = 50;

/** Reads, and the nightly routine that went well: hundreds of rows that say nothing changed. */
const ROUTINE_KINDS: string[] = [
  ProjectActivityKind.SQL_EXECUTED,
  ProjectActivityKind.DATA_QUERY_EXECUTED,
  ProjectActivityKind.PROJECT_BACKUP_VERIFIED,
  ProjectActivityKind.PROJECT_BACKUP_OFFSITE_COPIED,
];

export type AttentionKind = 'setup_failed' | 'backup_failed' | 'backup_check_failed' | 'import_failed' | 'advisor_errors' | 'trash';

export interface AttentionItem {
  kind: AttentionKind;
  projectId: string;
  projectName: string;
  /** When it happened; for `trash`, when the project is deleted for good. */
  at: string;
  /** `advisor_errors`: how many the last scan found. */
  count?: number;
}

/** Most urgent first. */
const ORDER: AttentionKind[] = ['setup_failed', 'backup_failed', 'backup_check_failed', 'import_failed', 'advisor_errors', 'trash'];

/** What happens across the projects of one or all of a user's organizations. Any member may read it. */
@Injectable()
export class ProjectOverviewService {
  private readonly logger = new Logger(ProjectOverviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  private async teams(userId: string, teamId: string | undefined): Promise<string[]> {
    if (teamId === 'all') {
      return (await this.prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } })).map((m) => m.teamId);
    }
    // Only a string is an id: `?teamId[not]=x` arrives as an object, which Prisma reads as an operator.
    if (typeof teamId !== 'string' || !teamId) throw new ForbiddenException(coded('TEAM_NOT_SPECIFIED', 'No team specified'));
    const member = await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } }, select: { id: true } });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    return [teamId];
  }

  /** Only what is recorded: a failure whose next attempt succeeded is not listed. */
  async attention(userId: string, teamId: string | undefined, now: Date = new Date()): Promise<{ items: AttentionItem[]; total: number }> {
    const teamIds = await this.teams(userId, teamId);
    const projects = await this.prisma.project.findMany({
      where: { teamId: { in: teamIds } },
      select: { id: true, name: true, status: true, deletedAt: true, createdAt: true },
    });
    const live = projects.filter((p) => p.status === 'ACTIVE' || p.status === 'PAUSED');
    const byId = new Map(projects.map((p) => [p.id, p]));
    const [failures, scans] = await Promise.all([this.lastFailures(live.map((p) => p.id), now), this.lastScans(live.map((p) => p.id))]);

    const items: AttentionItem[] = [];
    for (const f of failures) {
      const p = byId.get(f.project_id)!;
      // The nightly job skips a sleeping project: its last failure says nothing about now.
      if (f.topic !== 'import_failed' && p.status !== 'ACTIVE') continue;
      items.push({ kind: f.topic, projectId: p.id, projectName: p.name, at: f.created_at.toISOString() });
    }
    for (const [projectId, scan] of scans) {
      if (scan.errors > 0) items.push({ kind: 'advisor_errors', projectId, projectName: byId.get(projectId)!.name, at: scan.at, count: scan.errors });
    }
    for (const p of projects) {
      if (p.status === 'FAILED') items.push({ kind: 'setup_failed', projectId: p.id, projectName: p.name, at: p.createdAt.toISOString() });
      if (p.status === 'DELETED' && p.deletedAt) {
        const at = new Date(p.deletedAt.getTime() + TRASH_RETENTION_MS);
        // Past it the hourly purge is on its way, or keeps the project for a reason of its own.
        if (at > now) items.push({ kind: 'trash', projectId: p.id, projectName: trashedDisplayName(p.name), at: at.toISOString() });
      }
    }
    // The newest failure first; of the projects in the trash, the one deleted next.
    items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.kind === 'trash' ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
    return { items: items.slice(0, MAX_ATTENTION), total: items.length };
  }

  /** The last nightly backup, backup check and import of each project, where that one failed. */
  private async lastFailures(ids: string[], now: Date) {
    if (ids.length === 0) return [];
    const since = new Date(now.getTime() - FAILURE_WINDOW_DAYS * DAY_MS);
    const { PROJECT_BACKUP_VERIFIED: verified, PROJECT_BACKUP_VERIFICATION_FAILED: unverified } = ProjectActivityKind;
    const rows = await this.prisma.$queryRaw<
      { project_id: string; topic: 'backup_failed' | 'backup_check_failed' | 'import_failed'; failed: boolean; created_at: Date }[]
    >`
      SELECT DISTINCT ON (project_id, topic) project_id, topic, failed, created_at FROM (
        SELECT project_id, created_at,
               CASE WHEN title IN (${AUTO_BACKUP_FAILED}, ${AUTO_BACKUP_DONE}) THEN 'backup_failed'
                    WHEN kind IN (${verified}, ${unverified}) THEN 'backup_check_failed'
                    ELSE 'import_failed' END AS topic,
               title = ${AUTO_BACKUP_FAILED} OR kind = ${unverified} OR kind LIKE '%.failed' AND title <> ${AUTO_BACKUP_DONE} AS failed
          FROM project_activity_logs
         WHERE project_id = ANY(${ids}) AND created_at >= ${since.toISOString()}::timestamp
           AND (title IN (${AUTO_BACKUP_FAILED}, ${AUTO_BACKUP_DONE}) OR kind IN (${verified}, ${unverified})
                OR kind ~ '^([a-z]+_migration|supabase_import|data_import)[.](completed|failed|cancelled)$')
      ) r ORDER BY project_id, topic, created_at DESC`;
    return rows.filter((r) => r.failed);
  }

  /** What the last scans found, where somebody opened the advisors in the last days. Never starts one. */
  private async lastScans(ids: string[]): Promise<Map<string, LastAdvisorScan>> {
    const out = new Map<string, LastAdvisorScan>();
    if (ids.length === 0) return out;
    try {
      const values = await this.redis.mget(...ids.map(lastAdvisorScanKey));
      values.forEach((v, i) => {
        if (v) out.set(ids[i], JSON.parse(v) as LastAdvisorScan);
      });
    } catch (err: any) {
      this.logger.warn(`Advisor results left out of an overview: ${err?.message ?? err}`);
    }
    return out;
  }

  /** The newest changes across the projects, without reads and the nightly routine. */
  async activity(userId: string, teamId: string | undefined, limit = 8, now: Date = new Date()) {
    const teamIds = await this.teams(userId, teamId);
    const projects = await this.prisma.project.findMany({
      where: { teamId: { in: teamIds }, status: { not: 'DELETED' } },
      select: { id: true, name: true },
    });
    if (projects.length === 0) return { items: [] };
    const take = Math.min(Math.max(Math.trunc(limit), 1), MAX_ACTIVITY);
    const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * DAY_MS);
    // One short index walk per project (project_id, created_at DESC), instead of sorting every row of them all.
    const rows = await this.prisma.$queryRaw<
      { id: string; project_id: string; user_id: string | null; kind: string; title: string; created_at: Date }[]
    >`
      SELECT l.id, l.project_id, l.user_id, l.kind, l.title, l.created_at
        FROM unnest(${projects.map((p) => p.id)}::text[]) AS p(id)
       CROSS JOIN LATERAL (
         SELECT * FROM project_activity_logs
          WHERE project_id = p.id AND created_at >= ${since.toISOString()}::timestamp AND kind <> ALL(${ROUTINE_KINDS}) AND title <> ${AUTO_BACKUP_DONE}
          ORDER BY created_at DESC LIMIT ${take}
       ) l
       ORDER BY l.created_at DESC LIMIT ${take}`;
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.user_id).filter((v): v is string => !!v))] } },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    const userName = new Map(users.map((u) => [u.id, [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email]));
    const projectName = new Map(projects.map((p) => [p.id, p.name]));
    return {
      items: rows.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        projectName: projectName.get(r.project_id)!,
        kind: r.kind,
        title: r.title,
        // The code lets the dashboard write the title in the reader's language.
        ...activityCodes({ title: r.title }),
        createdAt: r.created_at.toISOString(),
        userId: r.user_id,
        actorName: r.user_id ? (userName.get(r.user_id) ?? null) : null,
      })),
    };
  }
}
