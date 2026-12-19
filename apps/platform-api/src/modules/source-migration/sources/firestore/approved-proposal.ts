import { NOT_MIGRATED_ID_SAMPLE, type NotMigratedEntry } from '../../progress';
import { isValidCollectionName } from '../../targets/document-target';
import { collectionNames, isUnitPattern } from './firestore-naming';
import { DISCOVERY_GAP_REASONS, MAX_UNITS, type DiscoveryGapCode } from './firestore-source';

/**
 * The proposal comes back from the browser when the user presses Start, so it is untrusted: only the parts the run
 * needs are kept (which Firestore collection goes into which basefyio collection, and what was unticked), each
 * checked. Field lists, notes and "not migrated" texts are dropped: the run's report is written by the server.
 * Target names are worked out again here with the naming rule (firestore-naming.ts) over every unit of the
 * proposal; a proposal whose names differ from the rule's is refused. What discovery could not reach comes back
 * as gap codes only, with the server's own reason text.
 */
export interface ApprovedUnit {
  source: string;
  target: string;
}

/** An approved document proposal of any document source (the run follows it, not a recomputed one). */
export interface ApprovedDocumentProposal<S extends string> {
  version: 1;
  source: S;
  units: ApprovedUnit[];
  /** Units the user unticked (reported as not migrated). */
  skipped: string[];
  /** What discovery could not reach (collections past the limit, too deep, under unsampled documents). */
  gaps: NotMigratedEntry[];
  createdAt: string | null;
}

export type ApprovedProposal = ApprovedDocumentProposal<'firestore'>;

/** What differs between document sources when a proposal comes back: its kind, its unit names, its naming rule. */
export interface DocumentProposalRules<S extends string> {
  source: S;
  /** The source's name in messages ("The proposal is not a … proposal"). */
  label: string;
  maxUnits: number;
  isUnit(v: unknown): v is string;
  /** The naming rule over every unit of the proposal, as validate applied it. */
  names(units: string[]): Map<string, string>;
  /** Discovery gaps the source lets the client carry back (codes only); none by default. */
  parseGaps?(raw: unknown): NotMigratedEntry[];
}

const GAP_KINDS: Record<DiscoveryGapCode, string> = {
  'beyond-limit': 'collection',
  'too-deep': 'subcollection',
  'unsampled-parents': 'subcollection',
};

/** A Firestore collection path pattern of any depth (too-deep units are deeper than unitCollections allows). */
function isPathPattern(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 4000 && !/[\u0000-\u001f\u007f]/.test(v);
}

function parseGaps(raw: unknown): NotMigratedEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: NotMigratedEntry[] = [];
  const seen = new Set<string>();
  for (const e of raw.slice(0, 50)) {
    const code = (e as Record<string, unknown>)?.code;
    if (typeof code !== 'string' || !(code in GAP_KINDS) || seen.has(code)) continue;
    seen.add(code);
    const c = code as DiscoveryGapCode;
    const ids = Array.isArray((e as any).ids) ? ((e as any).ids as unknown[]).filter(isPathPattern).slice(0, NOT_MIGRATED_ID_SAMPLE) : [];
    const n = Number((e as any).count);
    const count = Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000 ? n : ids.length;
    out.push({ kind: GAP_KINDS[c], code: c, count, reason: DISCOVERY_GAP_REASONS[c], ...(ids.length ? { ids } : {}) });
  }
  return out;
}

export class ProposalError extends Error {}

const FIRESTORE_RULES: DocumentProposalRules<'firestore'> = {
  source: 'firestore',
  label: 'Firestore',
  maxUnits: MAX_UNITS,
  isUnit: isUnitPattern,
  names: collectionNames,
  parseGaps,
};

export function parseApprovedProposal(raw: unknown): ApprovedProposal {
  return parseApprovedDocumentProposal(raw, FIRESTORE_RULES);
}

/** The approved proposal of a document source, checked against that source's rules (see the comment above). */
export function parseApprovedDocumentProposal<S extends string>(raw: unknown, rules: DocumentProposalRules<S>): ApprovedDocumentProposal<S> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProposalError('The proposal is missing.');
  const p = raw as Record<string, unknown>;
  if (p.version !== 1 || p.source !== rules.source || p.target !== 'NOSQL') {
    throw new ProposalError(`The proposal is not a ${rules.label} proposal. Validate the source again.`);
  }
  if (!Array.isArray(p.units) || p.units.length === 0 || p.units.length > rules.maxUnits) {
    throw new ProposalError('The proposal lists no collections.');
  }
  const units: ApprovedUnit[] = [];
  const skipped: string[] = [];
  const sources = new Set<string>();
  const targets = new Set<string>();
  // The rule's names for every unit of the proposal, as validate made them.
  const ruleNames = rules.names((p.units as unknown[]).map((u) => (u as Record<string, unknown>)?.source).filter(rules.isUnit));
  for (const u of p.units as unknown[]) {
    const unit = (u ?? {}) as Record<string, unknown>;
    if (!rules.isUnit(unit.source)) throw new ProposalError('The proposal names a collection path that is not valid.');
    if (sources.has(unit.source)) throw new ProposalError('The proposal names a collection twice.');
    sources.add(unit.source);
    if (unit.skip === true) {
      skipped.push(unit.source);
      continue;
    }
    if (unit.as !== undefined && unit.as !== 'collection') {
      throw new ProposalError(`Only "collection" targets are supported for ${rules.label}.`);
    }
    if (!isValidCollectionName(unit.target)) {
      throw new ProposalError(
        `"${String(unit.target).slice(0, 64)}" is not a valid collection name (letters, digits and "_", starting with a letter or "_", at most 63).`,
      );
    }
    if (ruleNames.get(unit.source) !== unit.target) {
      throw new ProposalError('The proposal\'s collection names do not match the naming rule. Validate the source again.');
    }
    const lower = unit.target.toLowerCase();
    if (targets.has(lower)) throw new ProposalError(`Two collections would be written into "${unit.target}".`);
    targets.add(lower);
    units.push({ source: unit.source, target: unit.target });
  }
  if (!units.length) throw new ProposalError('Select at least one collection to migrate.');
  const createdAt = typeof p.createdAt === 'string' && !Number.isNaN(Date.parse(p.createdAt)) ? p.createdAt : null;
  return { version: 1, source: rules.source, units, skipped, gaps: rules.parseGaps ? rules.parseGaps(p.notMigrated) : [], createdAt };
}
