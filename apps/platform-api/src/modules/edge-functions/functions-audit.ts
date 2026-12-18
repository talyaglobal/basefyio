import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

/** Audit actions of Functions (Stage 19). Secrets keep their own `function_secrets.*` rows. */
export type FunctionsAuditAction =
  | 'functions.deploy'
  | 'functions.activate'
  | 'functions.delete'
  | 'functions.switch_on'
  | 'functions.switch_off'
  | 'functions.suspend'
  | 'functions.unsuspend'
  | 'functions.default_on_for_new_projects'
  | 'functions.trigger_create'
  | 'functions.trigger_update'
  | 'functions.trigger_delete'
  | 'functions.schedule_create'
  | 'functions.schedule_update'
  | 'functions.schedule_delete'
  | 'functions.events_retry'
  | 'functions.egress_change'
  | 'functions.db_path_on'
  | 'functions.db_path_off';

const ACTIVITY_TITLES: Partial<Record<FunctionsAuditAction, string>> = {
  'functions.deploy': 'Function deployed',
  'functions.activate': 'Function version activated',
  'functions.delete': 'Function deleted',
  'functions.switch_on': 'Functions turned on',
  'functions.switch_off': 'Functions turned off',
  'functions.suspend': 'Functions suspended',
  'functions.unsuspend': 'Functions unsuspended',
  'functions.trigger_create': 'Function trigger added',
  'functions.trigger_update': 'Function trigger changed',
  'functions.trigger_delete': 'Function trigger removed',
  'functions.schedule_create': 'Function schedule added',
  'functions.schedule_update': 'Function schedule changed',
  'functions.schedule_delete': 'Function schedule removed',
  'functions.egress_change': 'Function egress allow-list changed',
  'functions.db_path_on': 'Function database access turned on',
  'functions.db_path_off': 'Function database access turned off',
};

/**
 * One row of the project's activity log (the Logs page) for a Functions action, so the log shows Functions next to
 * SQL, settings and branches. Never throws; names only, never secret values or code. Actions with no title here
 * (platform-level or internal) are not shown to the project.
 */
export async function recordFunctionsActivity(
  prisma: PrismaService,
  logger: Logger,
  entry: {
    userId: string | undefined;
    kind: string;
    title?: string;
    projectId: string | null;
    metadata?: Record<string, unknown>;
    success?: boolean;
  },
): Promise<void> {
  const title = entry.title ?? ACTIVITY_TITLES[entry.kind as FunctionsAuditAction];
  if (!entry.projectId || !title) return;
  const m = entry.metadata ?? {};
  const subject = typeof m.slug === 'string' ? m.slug : typeof m.function === 'string' ? m.function : null;
  try {
    await prisma.projectActivityLog.create({
      data: {
        projectId: entry.projectId,
        userId: entry.userId ?? null,
        kind: entry.kind,
        title: `${title}${subject ? `: ${subject}` : ''}${entry.success === false ? ' (failed)' : ''}`,
        metadata: m as any,
      },
    });
  } catch (e: any) {
    logger.warn(`Functions activity row (${entry.kind}) not written: ${e?.message ?? e}`);
  }
}

/**
 * One `audit_logs` row for a Functions action. Never throws and never blocks the action it records: a failed
 * write is logged as a warning. Values of secrets and code never go into the row, only names and numbers.
 */
export async function auditFunctions(
  prisma: PrismaService,
  logger: Logger,
  entry: {
    userId: string | undefined;
    via: 'session' | 'token' | 'root' | 'system';
    action: FunctionsAuditAction;
    projectId: string | null;
    metadata?: Record<string, unknown>;
    severity?: 'LOW' | 'MEDIUM' | 'HIGH';
    success?: boolean;
  },
): Promise<void> {
  if (!entry.userId) return;
  await recordFunctionsActivity(prisma, logger, { ...entry, kind: entry.action });
  try {
    await prisma.auditLog
    .create({
      data: {
        traceId: randomUUID(),
        actorUserId: entry.userId,
        actorRole: entry.via === 'root' ? 'ROOT' : entry.via === 'token' ? 'API_TOKEN' : entry.via === 'system' ? 'SYSTEM' : 'TEAM_MEMBER',
        action: entry.action,
        resourceType: 'edge_function',
        resourceId: entry.projectId,
        severity: entry.severity ?? 'MEDIUM',
        success: entry.success ?? true,
        metadataJson: { ...(entry.metadata ?? {}), projectId: entry.projectId, via: entry.via } as any,
      },
    })
    .catch((e: any) => logger.warn(`Functions audit row (${entry.action}) not written: ${e?.message ?? e}`));
  } catch (e: any) {
    logger.warn(`Functions audit row (${entry.action}) not written: ${e?.message ?? e}`);
  }
}
