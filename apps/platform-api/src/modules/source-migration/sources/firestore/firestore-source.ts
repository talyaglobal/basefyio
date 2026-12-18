import { createHash } from 'crypto';
import type { SafeDialer } from '../../net/safe-dial';
import { NOT_MIGRATED_ID_SAMPLE, type NotMigratedEntry } from '../../progress';
import {
  SourceError,
  type Batch,
  type Cursor,
  type MigrationProposal,
  type MigrationSource,
  type ProposeOptions,
  type ProposedField,
  type ProposedFieldType,
  type SourceCatalog,
  type SourceCount,
  type SourceSession,
  type SourceSummary,
  type SourceUnit,
} from '../../source';
import { documentLimitViolation } from '../../../data-engine/document-validation';
import { findUnsafeKey } from '../../../projects/collection-key-policy';
import type { DocumentRecord } from '../../targets/document-target';
import {
  FIRESTORE_HOST,
  FirestoreClient,
  MAX_RESPONSE_BYTES,
  MAX_SINGLE_DOCUMENT_BYTES,
  type FirestoreDocument,
} from './firestore-client';
import { GOOGLE_TOKEN_URL, GoogleTokenProvider } from './google-token';
import {
  collectionNames,
  MAX_COLLECTION_LEVELS,
  parentUnit,
  unitCollections,
} from './firestore-naming';
import {
  fromFirestoreFields,
  proposedType,
  relativeDocumentPath,
  type FirestoreValue,
  type MappingIssue,
} from './firestore-values';
import type { ServiceAccountCredentials } from './service-account';

/** The two hosts a Firestore migration ever reaches. */
export const FIRESTORE_FIXED_HOSTS: ReadonlySet<string> = new Set([FIRESTORE_HOST, new URL(GOOGLE_TOKEN_URL).hostname]);

/** Field names the migration writes into every document. */
export const FIRESTORE_ID_FIELD = '_firestoreId';
export const FIRESTORE_PARENT_FIELD = '_parent';

/** Proposal sampling bounds. */
export const DEFAULT_SAMPLE_SIZE = 20;
export const MAX_SAMPLE_SIZE = 50;
/**
 * Bytes of sampled documents one validation reads in all. Only field types, sizes and counts are kept from a
 * sample (never the documents), and once this much has been read the rest of the collections are listed without
 * a field sample, which the proposal says.
 */
export const SAMPLE_BYTE_BUDGET = 16 * 1024 * 1024;
/** Root collection ids read to count what lies beyond MAX_UNITS. */
const MAX_ROOT_LISTING = 2_000;
/**
 * Longest collection path (pattern) discovery keeps. A longer one is counted as not migrated and its text is
 * not kept, so a source built to hold huge ids cannot make discovery hold huge strings.
 */
export const MAX_UNIT_PATH = 1024;
/** Distinct field paths one collection's statistics keep. */
const MAX_FIELD_PATHS = 2_000;
/** Sampled documents per collection whose subcollections are listed. */
const SUBCOLLECTION_PROBES = 5;
/** A Google request that stays silent this long fails and is retried. */
export const TRANSPORT_IDLE_TIMEOUT_MS = 30_000;
/** Most collections one migration lists. */
export const MAX_UNITS = 200;
/** Most field paths a proposal lists per collection. */
const MAX_PROPOSED_FIELDS = 100;
/** Documents per second assumed for the time estimate (a rough figure, shown as an estimate). */
const ASSUMED_DOCS_PER_SECOND = 300;

export const SECURITY_RULES_NOT_MIGRATED: NotMigratedEntry = {
  kind: 'security rules',
  count: 1,
  reason:
    'Firestore security rules are not read or migrated. Migrated collections allow only the service role until you add access policies (row-level security) in basefyio.',
};

export interface FirestoreOpenOptions {
  /**
   * Test seam: a fetch used instead of the dialer's. Production code never passes it and no environment variable
   * sets it; the fixed-host guard below wraps it either way.
   */
  transport?: typeof fetch;
  isCancelled?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  baseDelayMs?: number;
  /** Sample budget override (tests); production uses SAMPLE_BYTE_BUDGET. */
  sampleBudgetBytes?: number;
}

/**
 * Refuses any request to a host other than the two fixed Google hosts, and anything but https. Wraps the dialer's
 * fetch (which already refuses private addresses and redirects), so a mistake in URL building cannot reach a host
 * a user chose.
 */
export function fixedHostFetch(inner: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.protocol !== 'https:' || !FIRESTORE_FIXED_HOSTS.has(url.hostname) || url.port || url.username || url.password) {
      throw new SourceError('not_allowed', 'Only the fixed Google hosts may be reached.');
    }
    return inner(input as any, init);
  }) as typeof fetch;
}

/** RFC 4122 version 5 (SHA-1, name-based) uuid. */
export function uuidV5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0, 16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Namespace for document ids derived from Firestore paths (a fixed random uuid). */
const FIRESTORE_ID_NAMESPACE = '6f1c3d5e-2b7a-4c8e-9d10-5a3b2c1e0f47';

export interface MappedDocument {
  record: DocumentRecord;
  /** Relative path ("users/u1/posts/p1"). */
  path: string;
  issues: MappingIssue[];
}

/** A Firestore document as the row a migration writes: same id on every run (upsert), source id and parent kept. */
export function mapDocument(projectId: string, doc: FirestoreDocument): MappedDocument {
  const path = relativeDocumentPath(doc.name);
  const parts = path.split('/');
  const id = parts[parts.length - 1];
  const parent = parts.length > 2 ? parts.slice(0, -2).join('/') : null;
  const issues: MappingIssue[] = [];
  const data = fromFirestoreFields(doc.fields ?? {}, '', issues);
  if (FIRESTORE_ID_FIELD in data || (parent && FIRESTORE_PARENT_FIELD in data)) {
    issues.push({ kind: 'reserved-field', path: FIRESTORE_ID_FIELD in data ? FIRESTORE_ID_FIELD : FIRESTORE_PARENT_FIELD });
  }
  data[FIRESTORE_ID_FIELD] = id;
  if (parent) data[FIRESTORE_PARENT_FIELD] = parent;
  return {
    path,
    issues,
    record: {
      id: uuidV5(`${projectId}/${path}`, FIRESTORE_ID_NAMESPACE),
      sourceId: path,
      data,
      createdAt: doc.createTime ?? null,
      updatedAt: doc.updateTime ?? null,
    },
  };
}

function oversizedOf(names: string[]): Pick<FirestorePage, 'oversized'> {
  return names.length ? { oversized: names.map(relativeDocumentPath) } : {};
}

/** A page of one unit's documents, with the source count of the parent it finished (subcollections). */
export interface FirestorePage {
  unit: string;
  documents: FirestoreDocument[];
  /** Set on the last page of a parent document's subcollection: what Firestore counts there. */
  parentCount?: { parent: string; count: number | null };
  /** Subcollections: parent documents looked at so far, sent after each parent (a heartbeat, documents empty). */
  parentsWalked?: number;
  /** Relative paths of documents too large to read at all; they are skipped and must be reported. */
  oversized?: string[];
}

/**
 * Codes of what discovery could not reach. They travel in the proposal so the run can report them; the run
 * writes its own reason text for each code (approved-proposal.ts), never the client's.
 */
export type DiscoveryGapCode = 'beyond-limit' | 'too-deep' | 'unsampled-parents';

export const DISCOVERY_GAP_REASONS: Record<DiscoveryGapCode, string> = {
  'beyond-limit': `Only the first ${MAX_UNITS} collections are listed and migrated; these were not.`,
  'too-deep': `Subcollections more than ${MAX_COLLECTION_LEVELS} levels deep are not migrated.`,
  'unsampled-parents':
    'Subcollections are found under a few sampled documents of each collection. A subcollection that only exists under other documents is not found, so it is not migrated; the count is not known.',
};

/** What the sample showed will not map, counted as the documents go by. */
interface SampleFindings {
  limits: number;
  keys: number;
  unknown: Set<string>;
  bigIntegers: number;
}

interface UnitSample {
  /** Documents whose fields were looked at. */
  sampled: number;
  /** Their JSON size in all. */
  bytes: number;
  /** Relative paths of up to SUBCOLLECTION_PROBES documents, where subcollections are looked for. */
  probes: string[];
  /** Field statistics until the proposal is built; then only `fieldList` is kept. */
  stats: FieldStats | null;
  fieldList?: ProposedField[];
  findings: SampleFindings;
  estimatedRows: number | null;
  countMethod: SourceCount['method'];
  /** Parent documents probed for this subcollection, and how many of them held it. */
  probedParents?: number;
  /** No field sample: the session's sample budget was used up first. */
  budgetSkipped?: boolean;
}

/** Field paths, their types and in how many documents they occur, added one document at a time. */
export class FieldStats {
  private readonly seen = new Map<string, { types: Set<ProposedFieldType>; docs: number; references?: string }>();
  private docs = 0;

  add(doc: FirestoreDocument): void {
    const inThisDoc = new Set<string>();
    const visit = (v: FirestoreValue, path: string, depth: number) => {
      if (depth > 8) return;
      let e = this.seen.get(path);
      if (!e) {
        if (this.seen.size >= MAX_FIELD_PATHS) return;
        e = { types: new Set(), docs: 0 };
        this.seen.set(path, e);
      }
      const t = proposedType(v);
      e.types.add(t);
      if (!inThisDoc.has(path)) {
        inThisDoc.add(path);
        e.docs++;
      }
      if (t === 'reference' && typeof v.referenceValue === 'string') {
        const rel = relativeDocumentPath(v.referenceValue).split('/');
        e.references = rel.slice(0, -1).map((s, i) => (i % 2 === 1 ? '{}' : s)).join('/');
      }
      if (t === 'object') {
        for (const [k, child] of Object.entries(v.mapValue?.fields ?? {})) visit(child as FirestoreValue, `${path}.${k}`, depth + 1);
      } else if (t === 'array') {
        for (const item of v.arrayValue?.values ?? []) visit(item, `${path}[]`, depth + 1);
      }
    };
    for (const [k, v] of Object.entries(doc.fields ?? {})) visit(v, k, 2);
    this.docs++;
  }

  result(): ProposedField[] {
    const n = this.docs;
    return [...this.seen.entries()]
      .map(([path, e]) => ({
        path,
        types: [...e.types].sort(),
        presence: n ? Math.round((e.docs / n) * 100) / 100 : 0,
        ...(e.references ? { references: e.references } : {}),
      }))
      .sort((a, b) => b.presence - a.presence || (a.path < b.path ? -1 : 1))
      .slice(0, MAX_PROPOSED_FIELDS);
  }
}

export class FirestoreSession implements SourceSession {
  private catalog: SourceCatalog | null = null;
  private readonly samples = new Map<string, UnitSample>();
  private readonly notes: string[] = [];
  /** Bytes of sampled documents read so far (see SAMPLE_BYTE_BUDGET). */
  private sampledBytes = 0;
  private readonly sampleBudget: number;

  constructor(
    readonly projectId: string,
    readonly client: FirestoreClient,
    private readonly tokens: GoogleTokenProvider,
    private readonly privateKey: string,
    opts: { sampleBudgetBytes?: number } = {},
  ) {
    this.sampleBudget = opts.sampleBudgetBytes ?? SAMPLE_BYTE_BUDGET;
  }

  /** Bytes of sampled documents this session has read (for tests and the log). */
  get sampleBytesRead(): number {
    return this.sampledBytes;
  }

  private get budgetLeft(): boolean {
    return this.sampledBytes < this.sampleBudget;
  }

  /** Everything a redactor must hide for this session: the key, and the token in use. */
  secrets(): string[] {
    return [this.privateKey, this.tokens.current() ?? ''].filter(Boolean);
  }

  async summary(): Promise<SourceSummary> {
    const catalog = await this.introspect();
    const known = catalog.units.filter((u) => u.estimatedRows !== null);
    return {
      version: 'Cloud Firestore (default database)',
      bytes: null,
      counts: { units: catalog.units.length, rows: known.length ? known.reduce((n, u) => n + (u.estimatedRows ?? 0), 0) : null },
      // The roles a service account holds cannot be read with the datastore scope. Only read methods are called,
      // and the docs ask for the Cloud Datastore Viewer role; see the proposal notes.
      canWrite: false,
    };
  }

  async introspect(opts: { sampleSize?: number } = {}): Promise<SourceCatalog> {
    if (this.catalog) return this.catalog;
    const sampleSize = Math.min(MAX_SAMPLE_SIZE, Math.max(1, opts.sampleSize ?? DEFAULT_SAMPLE_SIZE));
    const units: SourceUnit[] = [];
    const roots = await this.client.listCollectionIds(undefined, MAX_ROOT_LISTING);
    // The queue never holds more than the units still allowed (units + queue <= MAX_UNITS); what does not fit
    // is only counted, with a few sample paths, so discovery memory stays bounded whatever the source holds.
    const queue: string[] = [];
    const queued = new Set<string>();
    const beyond = new GapTally();
    const tooDeep = new GapTally();
    for (const r of roots) {
      if (r.length > MAX_UNIT_PATH) beyond.add(null);
      else if (queue.length < MAX_UNITS) {
        queue.push(r);
        queued.add(r);
      } else beyond.add(r);
    }
    let probesShort = false;

    while (queue.length) {
      const unit = queue.shift()!;
      const ids = unitCollections(unit);
      if (!ids) continue;
      const sample = ids.length === 1 ? await this.sampleRoot(ids[0], sampleSize) : await this.sampleSub(unit, sampleSize);
      this.samples.set(unit, sample);
      const avg = sample.sampled ? Math.round(sample.bytes / sample.sampled) : null;
      units.push({
        name: unit,
        ...(parentUnit(unit) ? { namespace: parentUnit(unit)! } : {}),
        kind: ids.length === 1 ? 'collection' : 'subcollection',
        estimatedRows: sample.estimatedRows,
        estimatedBytes: avg !== null && sample.estimatedRows !== null ? avg * sample.estimatedRows : null,
      });
      if (sample.estimatedRows === null || sample.estimatedRows > sample.probes.length) probesShort = true;

      // Subcollections: listed under a few sampled documents of this collection.
      const found = new Set<string>();
      for (const path of sample.probes) {
        for (const sub of await this.client.listCollectionIds(path, MAX_UNITS)) found.add(sub);
      }
      for (const sub of [...found].sort()) {
        const child = `${unit}/{}/${sub}`;
        if (child.length > MAX_UNIT_PATH) {
          beyond.add(null);
          continue;
        }
        if (ids.length >= MAX_COLLECTION_LEVELS) {
          tooDeep.add(child);
          continue;
        }
        if (!unitCollections(child) || queued.has(child)) continue;
        if (units.length + queue.length >= MAX_UNITS) {
          beyond.add(child);
          continue;
        }
        queue.push(child);
        queued.add(child);
      }
    }

    const notMigrated: NotMigratedEntry[] = [{ ...SECURITY_RULES_NOT_MIGRATED }];
    if (beyond.count) {
      const atLeast = roots.length >= MAX_ROOT_LISTING ? 'at least ' : '';
      this.notes.push(`Only the first ${MAX_UNITS} collections are listed; ${atLeast}${beyond.count} more are not migrated.`);
      notMigrated.push(beyond.entry('beyond-limit', 'collection'));
    }
    if (tooDeep.count) {
      this.notes.push(DISCOVERY_GAP_REASONS['too-deep']);
      notMigrated.push(tooDeep.entry('too-deep', 'subcollection'));
    }
    if (probesShort) notMigrated.push({ ...gapEntry('unsampled-parents', 'subcollection', []), count: 0 });
    const skippedForBudget = [...this.samples.values()].filter((x) => x.budgetSkipped).length;
    if (skippedForBudget) {
      this.notes.push(
        `Field samples stop after ${Math.round(this.sampleBudget / 1024 / 1024)} MB of documents; ${skippedForBudget} collection(s) are listed without their fields. They are still migrated in full.`,
      );
    }
    this.notes.push(
      `Subcollections are found by looking under up to ${SUBCOLLECTION_PROBES} sampled documents of each collection; a subcollection that only exists under other documents is not listed.`,
    );
    this.catalog = { units, notMigrated };
    return this.catalog;
  }

  private emptySample(): Omit<UnitSample, 'estimatedRows' | 'countMethod'> {
    return { sampled: 0, bytes: 0, probes: [], stats: new FieldStats(), findings: { limits: 0, keys: 0, unknown: new Set(), bigIntegers: 0 } };
  }

  /** Fold sampled documents into the statistics and drop them; past the budget only their names are kept. */
  private absorb(sample: Omit<UnitSample, 'estimatedRows' | 'countMethod'>, docs: FirestoreDocument[], sampleSize: number): void {
    for (const d of docs) {
      if (sample.probes.length < SUBCOLLECTION_PROBES) sample.probes.push(relativeDocumentPath(d.name));
      if (sample.sampled >= sampleSize || !this.budgetLeft) continue;
      const size = Buffer.byteLength(JSON.stringify(d.fields ?? {}));
      this.sampledBytes += size;
      sample.bytes += size;
      sample.sampled++;
      sample.stats?.add(d);
      const m = mapDocument(this.projectId, d);
      if (documentLimitViolation(m.record.data)) sample.findings.limits++;
      else if (findUnsafeKey(m.record.data) !== null) sample.findings.keys++;
      for (const i of m.issues) {
        if (i.kind === 'unknown-type') sample.findings.unknown.add(i.type ?? 'unknown');
        if (i.kind === 'integer') sample.findings.bigIntegers++;
      }
    }
  }

  /**
   * Names of the first few documents only (no fields), for a collection sampled after the budget ran out.
   * Missing documents count too: they can hold subcollections.
   */
  private async probeNames(parent: string | undefined, collectionId: string): Promise<string[]> {
    const page = await this.client.listDocumentNames(parent, collectionId, undefined, SUBCOLLECTION_PROBES);
    return page.names.map(relativeDocumentPath).slice(0, SUBCOLLECTION_PROBES);
  }

  /**
   * Fewer probe documents than wanted: add "missing" documents by name (they have no fields, so queries never
   * return them, but they often hold the subcollections).
   */
  private async fillProbes(sample: { probes: string[] }, parents: Array<string | undefined>, collectionId: string): Promise<void> {
    for (const p of parents) {
      if (sample.probes.length >= SUBCOLLECTION_PROBES) return;
      for (const name of await this.probeNames(p, collectionId)) {
        if (sample.probes.length >= SUBCOLLECTION_PROBES) return;
        if (!sample.probes.includes(name)) sample.probes.push(name);
      }
    }
  }

  private async sampleRoot(collectionId: string, sampleSize: number): Promise<UnitSample> {
    const sample = this.emptySample();
    if (this.budgetLeft) {
      const { documents } = await this.client.queryPage(undefined, collectionId, { pageSize: sampleSize });
      this.absorb(sample, documents, sampleSize);
    } else {
      sample.probes = await this.probeNames(undefined, collectionId);
      (sample as UnitSample).budgetSkipped = true;
    }
    await this.fillProbes(sample, [undefined], collectionId);
    let estimatedRows: number | null = null;
    let countMethod: SourceCount['method'] = 'unavailable';
    try {
      estimatedRows = await this.client.count(undefined, collectionId);
      if (estimatedRows !== null) countMethod = 'exact';
    } catch (err) {
      if (!(err instanceof SourceError)) throw err;
    }
    return { ...sample, estimatedRows, countMethod };
  }

  /** A subcollection sampled under the parent documents that were probed for its parent unit. */
  private async sampleSub(unit: string, sampleSize: number): Promise<UnitSample> {
    const parent = parentUnit(unit)!;
    const collectionId = unit.split('/').pop()!;
    const parentSample = this.samples.get(parent);
    const parents = (parentSample?.probes ?? []).slice(0, SUBCOLLECTION_PROBES);
    const sample = this.emptySample();
    let budgetSkipped = false;
    let holders = 0;
    let counted = 0;
    let countable = true;
    for (const p of parents) {
      if (this.budgetLeft && sample.sampled < sampleSize) {
        const { documents: under } = await this.client.queryPage(p, collectionId, { pageSize: sampleSize - sample.sampled });
        if (under.length) holders++;
        this.absorb(sample, under, sampleSize);
      } else {
        if (!this.budgetLeft && sample.sampled === 0) budgetSkipped = true;
        if (sample.probes.length < SUBCOLLECTION_PROBES) {
          const names = await this.probeNames(p, collectionId);
          if (names.length) holders++;
          sample.probes.push(...names.slice(0, SUBCOLLECTION_PROBES - sample.probes.length));
        }
      }
      if (countable) {
        try {
          const n = await this.client.count(p, collectionId);
          if (n === null) countable = false;
          else counted += n;
        } catch (err) {
          if (!(err instanceof SourceError)) throw err;
          countable = false;
        }
      }
    }
    await this.fillProbes(sample, parents, collectionId);
    // Average per probed parent, times the parents the parent unit is thought to hold.
    const parentRows = parentSample?.estimatedRows ?? null;
    const estimatedRows =
      countable && parents.length && parentRows !== null ? Math.round((counted / parents.length) * parentRows) : null;
    return {
      ...sample,
      ...(budgetSkipped ? { budgetSkipped } : {}),
      estimatedRows,
      countMethod: estimatedRows === null ? 'unavailable' : 'estimated',
      probedParents: holders,
    };
  }

  /**
   * The mapping the user reviews: one basefyio collection per Firestore collection (subcollections named by the
   * rule in firestore-naming.ts), the fields seen in a sample, what will not map, and a rough size and time.
   */
  async propose(opts: ProposeOptions = {}): Promise<MigrationProposal> {
    const catalog = await this.introspect({ sampleSize: opts.sampleSize });
    const wanted = opts.units?.length ? new Set(opts.units) : null;
    const units = catalog.units.filter((u) => !wanted || wanted.has(u.name));
    const names = collectionNames(catalog.units.map((u) => u.name));
    const notMigrated: NotMigratedEntry[] = catalog.notMigrated.map((e) => ({ ...e }));
    const sampled: Record<string, number> = {};
    let rows = 0;
    let rowsKnown = false;
    let bytes = 0;
    let bytesKnown = false;

    const mapped = units.map((u) => {
      const sample = this.samples.get(u.name);
      sampled[u.name] = sample?.sampled ?? 0;
      if (u.estimatedRows !== null) {
        rows += u.estimatedRows;
        rowsKnown = true;
      }
      if (u.estimatedBytes !== null) {
        bytes += u.estimatedBytes;
        bytesKnown = true;
      }
      const target = names.get(u.name)!;
      if (sample) this.sampleFindings(u.name, target, sample, notMigrated);
      const parent = parentUnit(u.name);
      // The statistics are folded into a short field list once; the per-path maps are freed.
      if (sample && sample.stats) {
        sample.fieldList = sample.stats.result();
        sample.stats = null;
      }
      return {
        source: u.name,
        as: 'collection' as const,
        target,
        ...(parent ? { parent: { unit: parent, path: FIRESTORE_PARENT_FIELD } } : {}),
        fields: sample?.fieldList ?? [],
      };
    });

    return {
      version: 1,
      source: 'firestore',
      target: 'NOSQL',
      sampled,
      units: mapped,
      notMigrated,
      estimate: {
        rows: rowsKnown ? rows : null,
        bytes: bytesKnown ? bytes : null,
        seconds: rowsKnown ? Math.ceil(rows / ASSUMED_DOCS_PER_SECOND) + units.length : null,
      },
      createdAt: new Date().toISOString(),
      notes: [
        ...this.notes,
        'Each document keeps its Firestore id in the "_firestoreId" field; documents of a subcollection carry their parent document\'s path in "_parent".',
        'Realtime is switched on for every migrated collection, so db.<collection>.on(...) works right after the migration.',
        'basefyio cannot see which roles this service account holds. The migration only reads; give the account only the Cloud Datastore Viewer role.',
      ],
    };
  }

  /** What the sample shows will not come across, by collection (counts are of the sample, said so in the reason). */
  private sampleFindings(unit: string, target: string, sample: UnitSample, out: NotMigratedEntry[]): void {
    const { limits, keys, unknown, bigIntegers } = sample.findings;
    const of = `of ${sample.sampled} sampled`;
    if (limits) {
      out.push({ kind: 'document', name: target, count: limits, reason: `${limits} ${of} documents in ${unit} break the document size, nesting (8) or array (1000) limits and would be skipped.` });
    }
    if (keys) {
      out.push({ kind: 'document', name: target, count: keys, reason: `${keys} ${of} documents in ${unit} have field names with "." or a leading "$" and would be skipped.` });
    }
    if (unknown.size) {
      out.push({ kind: 'field', name: target, count: unknown.size, reason: `Values of type ${[...unknown].join(', ')} in ${unit} are not supported and would be left out.` });
    }
    if (bigIntegers) {
      out.push({ kind: 'value', name: target, count: bigIntegers, reason: `Integers beyond 2^53 in ${unit} are kept as text.` });
    }
  }

  /** Every document of a unit, a page at a time, in name order. */
  async *documents(unit: string, opts: { pageSize?: number; startAfterName?: string } = {}): AsyncGenerator<FirestorePage> {
    const ids = unitCollections(unit);
    if (!ids) throw new SourceError('not_supported', 'Not a collection path.');
    const collectionId = ids[ids.length - 1];
    if (ids.length === 1) {
      let after = opts.startAfterName;
      for (;;) {
        const res = await this.client.queryPage(undefined, collectionId, { pageSize: opts.pageSize, startAfterName: after });
        const page = res.documents;
        const oversized = res.oversized ?? [];
        if (page.length || oversized.length) yield { unit, documents: page, ...oversizedOf(oversized) };
        if (page.length + oversized.length < res.pageSize) return;
        after = oversized.length ? oversized[oversized.length - 1] : page[page.length - 1].name;
      }
    }
    let parentsWalked = 0;
    for await (const parent of this.documentPaths(parentUnit(unit)!)) {
      let after: string | undefined;
      let read = 0;
      for (;;) {
        const res = await this.client.queryPage(parent, collectionId, { pageSize: opts.pageSize, startAfterName: after });
        const page = res.documents;
        const oversized = res.oversized ?? [];
        read += page.length + oversized.length;
        const last = page.length + oversized.length < res.pageSize;
        let parentCount: FirestorePage['parentCount'];
        if (last && read > 0) {
          let count: number | null = null;
          try {
            count = await this.client.count(parent, collectionId);
          } catch (err) {
            if (!(err instanceof SourceError)) throw err;
          }
          parentCount = { parent, count };
        }
        if (page.length || oversized.length || parentCount) {
          yield { unit, documents: page, ...oversizedOf(oversized), ...(parentCount ? { parentCount } : {}) };
        }
        if (last) break;
        after = oversized.length ? oversized[oversized.length - 1] : page[page.length - 1].name;
      }
      parentsWalked++;
      yield { unit, documents: [], parentsWalked };
    }
  }

  /** Relative paths of every document of a unit, including "missing" parents that only hold subcollections. */
  private async *documentPaths(unit: string): AsyncGenerator<string> {
    const ids = unitCollections(unit)!;
    const collectionId = ids[ids.length - 1];
    const parents: AsyncIterable<string | undefined> =
      ids.length === 1 ? (async function* () { yield undefined; })() : this.documentPaths(parentUnit(unit)!);
    for await (const parent of parents) {
      let token: string | undefined;
      do {
        const page = await this.client.listDocumentNames(parent, collectionId, token);
        for (const name of page.names) yield relativeDocumentPath(name);
        token = page.nextPageToken;
      } while (token);
    }
  }

  /** Contract form of `documents`: plain JSON records with the migration's own fields. */
  async *rows(unit: string, after?: Cursor): AsyncIterable<Batch> {
    const startAfterName = typeof after === 'string' && unitCollections(unit)?.length === 1 ? after : undefined;
    for await (const page of this.documents(unit, { startAfterName })) {
      if (!page.documents.length) continue;
      const mapped = page.documents.map((d) => mapDocument(this.projectId, d));
      yield {
        unit,
        records: mapped.map((m) => ({ ...m.record.data })),
        cursor: page.documents[page.documents.length - 1].name,
        bytes: mapped.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.record.data)), 0),
      };
    }
  }

  /** Exact for a root collection (aggregation count); subcollections are counted per parent during the copy. */
  async count(unit: string): Promise<SourceCount> {
    const ids = unitCollections(unit);
    if (!ids) return { count: null, method: 'unavailable' };
    if (ids.length > 1) {
      const s = this.samples.get(unit);
      return { count: s?.estimatedRows ?? null, method: s?.estimatedRows != null ? 'estimated' : 'unavailable' };
    }
    try {
      const n = await this.client.count(undefined, ids[0]);
      return { count: n, method: n === null ? 'unavailable' : 'exact' };
    } catch (err) {
      if (err instanceof SourceError) return { count: null, method: 'unavailable' };
      throw err;
    }
  }

  async close(): Promise<void> {
    this.tokens.invalidate();
    this.samples.clear();
  }
}

/** Field paths, their types and how often they occur, from a sample (depth ≤ 8, at most MAX_PROPOSED_FIELDS). */
export function inferFields(docs: FirestoreDocument[]): ProposedField[] {
  const stats = new FieldStats();
  for (const d of docs) stats.add(d);
  return stats.result();
}

/** A count of paths discovery did not keep, with the first few as a sample. */
class GapTally {
  count = 0;
  readonly sample: string[] = [];
  add(path: string | null): void {
    this.count++;
    if (path !== null && this.sample.length < NOT_MIGRATED_ID_SAMPLE) this.sample.push(path);
  }
  entry(code: DiscoveryGapCode, kind: string): NotMigratedEntry {
    return { ...gapEntry(code, kind, this.sample), count: this.count };
  }
}

function gapEntry(code: DiscoveryGapCode, kind: string, units: string[]): NotMigratedEntry {
  return {
    kind,
    code,
    count: units.length,
    reason: DISCOVERY_GAP_REASONS[code],
    ...(units.length ? { ids: units.slice(0, NOT_MIGRATED_ID_SAMPLE) } : {}),
  };
}

/** The Firestore source kind: a service account in, a read-only session out. */
export class FirestoreSource implements MigrationSource<ServiceAccountCredentials> {
  readonly kind = 'firestore' as const;
  readonly target = 'NOSQL' as const;
  readonly requiresProposal = true;

  /** Opens a session: a token is fetched right away, so bad credentials fail here. */
  async open(creds: ServiceAccountCredentials, dial: SafeDialer, opts: FirestoreOpenOptions = {}): Promise<FirestoreSession> {
    const fetchFn = fixedHostFetch(
      opts.transport ?? dial.fetch({ maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: TRANSPORT_IDLE_TIMEOUT_MS }),
    );
    // Only for a page of one document (see MAX_SINGLE_DOCUMENT_BYTES).
    const largeFetch = fixedHostFetch(
      opts.transport ?? dial.fetch({ maxResponseBytes: MAX_SINGLE_DOCUMENT_BYTES, timeoutMs: TRANSPORT_IDLE_TIMEOUT_MS }),
    );
    const tokens = new GoogleTokenProvider(creds, fetchFn);
    await tokens.get();
    const client = new FirestoreClient(fetchFn, tokens, creds.projectId, {
      isCancelled: opts.isCancelled,
      sleep: opts.sleep,
      maxAttempts: opts.maxAttempts,
      baseDelayMs: opts.baseDelayMs,
      largeFetch,
    });
    return new FirestoreSession(creds.projectId, client, tokens, creds.privateKey, { sampleBudgetBytes: opts.sampleBudgetBytes });
  }
}
