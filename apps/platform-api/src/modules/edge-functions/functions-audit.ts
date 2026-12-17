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
  | 'functions.events_retry'
  | 'functions.egress_change'
  | 'functions.db_path_on'
  | 'functions.db_path_off';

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
}
