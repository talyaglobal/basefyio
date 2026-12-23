import type { MigrationSourceKind } from './source';
import { migrationWorkerMode } from './worker/migration-worker-mode';

/**
 * Switches for the migration sources. Every new source is off until its switch is on
 * (`MIGRATION_SOURCE_<KIND>=on`); off means its routes answer 404 and the panel shows "Coming soon".
 *
 * Document migrations (proposal + run) may become a paid feature (owner addition 2026-12-18). No price and no
 * plan is decided, so nothing here looks at a plan: the gate is a hook. Today the environment answers; when the
 * owner names the plan, a gate that reads the team's entitlement is passed to `setMigrationFeatureGate` and the
 * callers do not change.
 */

export type MigrationFeature =
  /** The source can be used at all. */
  | { kind: 'source'; source: MigrationSourceKind }
  /** The proposal step and the copy for document sources. */
  | { kind: 'document-migration' };

export interface MigrationFeatureContext {
  teamId: string;
  userId?: string;
}

export interface MigrationFeatureGate {
  isEnabled(feature: MigrationFeature, ctx: MigrationFeatureContext): Promise<boolean>;
}

const ON = new Set(['on', 'true', '1', 'yes']);

/**
 * Sources that dial user-supplied servers with a driver that buffers whatever a server announces. In production
 * they run only where no internet-facing api does their source I/O: in the migration worker (MIGRATION_WORKER=only)
 * or behind it (MIGRATION_WORKER=off, checks through the probe queue). With MIGRATION_WORKER unset in production
 * (NODE_ENV=production) they stay off whatever their switch says (security review 2026-12-19).
 */
const NEEDS_WORKER_IN_PRODUCTION: readonly MigrationSourceKind[] = ['mongodb', 'postgres', 'mysql', 'mssql', 'couchbase', 'pocketbase', 'appwrite'];

function heldOffInProduction(source: MigrationSourceKind, env: NodeJS.ProcessEnv): boolean {
  return (
    NEEDS_WORKER_IN_PRODUCTION.includes(source) &&
    String(env.NODE_ENV ?? '').trim() === 'production' &&
    migrationWorkerMode(env) === 'default'
  );
}

/** One boot warning per source whose switch is on but which stays off (see NEEDS_WORKER_IN_PRODUCTION). */
export function heldOffSourceWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  return NEEDS_WORKER_IN_PRODUCTION.filter(
    (source) => ON.has(String(env[envKey(source)] ?? '').trim().toLowerCase()) && heldOffInProduction(source, env),
  ).map(
    (source) =>
      `${envKey(source)} is on, but MIGRATION_WORKER is unset in production, so the source stays off: its source I/O ` +
      'must not run in the api. Deploy the migration worker and set MIGRATION_WORKER=off on the api.',
  );
}

function envKey(source: MigrationSourceKind): string {
  return `MIGRATION_SOURCE_${source.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

/** The default: environment switches only, the same for every team. */
export class EnvMigrationFeatureGate implements MigrationFeatureGate {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async isEnabled(feature: MigrationFeature): Promise<boolean> {
    if (feature.kind === 'source') {
      // The Supabase import predates the switches and stays on.
      if (feature.source === 'supabase') return true;
      if (heldOffInProduction(feature.source, this.env)) return false;
      return ON.has(String(this.env[envKey(feature.source)] ?? '').trim().toLowerCase());
    }
    return ON.has(String(this.env.MIGRATION_DOCUMENT_SOURCES ?? '').trim().toLowerCase());
  }
}

let gate: MigrationFeatureGate = new EnvMigrationFeatureGate();

/** Replace the gate (a plan binding later; a stub in tests). */
export function setMigrationFeatureGate(next: MigrationFeatureGate): void {
  gate = next;
}

export function migrationFeatureGate(): MigrationFeatureGate {
  return gate;
}

export { envKey as migrationSourceSwitchName };
