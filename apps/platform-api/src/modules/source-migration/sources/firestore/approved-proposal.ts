import { isValidCollectionName } from '../../targets/document-target';
import { isUnitPattern } from './firestore-naming';
import { MAX_UNITS } from './firestore-source';

/**
 * The proposal comes back from the browser when the user presses Start, so it is untrusted: only the parts the run
 * needs are kept (which Firestore collection goes into which basefyio collection, and what was unticked), each
 * checked. Field lists, notes and "not migrated" texts are dropped: the run's report is written by the server.
 */
export interface ApprovedUnit {
  source: string;
  target: string;
}

export interface ApprovedProposal {
  version: 1;
  source: 'firestore';
  units: ApprovedUnit[];
  /** Units the user unticked (for the record). */
  skipped: string[];
  createdAt: string | null;
}

export class ProposalError extends Error {}

export function parseApprovedProposal(raw: unknown): ApprovedProposal {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProposalError('The proposal is missing.');
  const p = raw as Record<string, unknown>;
  if (p.version !== 1 || p.source !== 'firestore' || p.target !== 'NOSQL') {
    throw new ProposalError('The proposal is not a Firestore proposal. Validate the source again.');
  }
  if (!Array.isArray(p.units) || p.units.length === 0 || p.units.length > MAX_UNITS) {
    throw new ProposalError('The proposal lists no collections.');
  }
  const units: ApprovedUnit[] = [];
  const skipped: string[] = [];
  const sources = new Set<string>();
  const targets = new Set<string>();
  for (const u of p.units as unknown[]) {
    const unit = (u ?? {}) as Record<string, unknown>;
    if (!isUnitPattern(unit.source)) throw new ProposalError('The proposal names a collection path that is not valid.');
    if (sources.has(unit.source)) throw new ProposalError('The proposal names a collection twice.');
    sources.add(unit.source);
    if (unit.skip === true) {
      skipped.push(unit.source);
      continue;
    }
    if (unit.as !== undefined && unit.as !== 'collection') {
      throw new ProposalError('Only "collection" targets are supported for Firestore.');
    }
    if (!isValidCollectionName(unit.target)) {
      throw new ProposalError(
        `"${String(unit.target).slice(0, 64)}" is not a valid collection name (letters, digits and "_", starting with a letter or "_", at most 63).`,
      );
    }
    const lower = unit.target.toLowerCase();
    if (targets.has(lower)) throw new ProposalError(`Two collections would be written into "${unit.target}".`);
    targets.add(lower);
    units.push({ source: unit.source, target: unit.target });
  }
  if (!units.length) throw new ProposalError('Select at least one collection to migrate.');
  const createdAt = typeof p.createdAt === 'string' && !Number.isNaN(Date.parse(p.createdAt)) ? p.createdAt : null;
  return { version: 1, source: 'firestore', units, skipped, createdAt };
}
