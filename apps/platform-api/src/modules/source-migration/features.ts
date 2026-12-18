import type { MigrationSourceKind } from './source';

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
