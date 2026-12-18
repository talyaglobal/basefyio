import { createHash } from 'crypto';
import type { SafeDialer } from '../../net/safe-dial';
import type { NotMigratedEntry } from '../../progress';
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
import { FIRESTORE_HOST, FirestoreClient, MAX_RESPONSE_BYTES, type FirestoreDocument } from './firestore-client';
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
export const MAX_SAMPLE_SIZE = 100;
/** Sampled documents per collection whose subcollections are listed. */
const SUBCOLLECTION_PROBES = 5;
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

/** A page of one unit's documents, with the source count of the parent it finished (subcollections). */
export interface FirestorePage {
  unit: string;
  documents: FirestoreDocument[];
  /** Set on the last page of a parent document's subcollection: what Firestore counts there. */
  parentCount?: { parent: string; count: number | null };
}

interface UnitSample {
  docs: FirestoreDocument[];
  estimatedRows: number | null;
  countMethod: SourceCount['method'];
  /** Parent documents probed for this subcollection, and how many of them held it. */
  probedParents?: number;
}

export class FirestoreSession implements SourceSession {
  private catalog: SourceCatalog | null = null;
  private readonly samples = new Map<string, UnitSample>();
  private readonly notes: string[] = [];

  constructor(
    readonly projectId: string,
    readonly client: FirestoreClient,
    private readonly tokens: GoogleTokenProvider,
    private readonly privateKey: string,
  ) {}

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
    const roots = await this.client.listCollectionIds(undefined, MAX_UNITS + 1);
    if (roots.length > MAX_UNITS) this.notes.push(`Only the first ${MAX_UNITS} collections are listed.`);
    const queue: string[] = roots.slice(0, MAX_UNITS);
    let deeperSkipped = false;

    while (queue.length && units.length < MAX_UNITS) {
      const unit = queue.shift()!;
      const ids = unitCollections(unit);
      if (!ids) continue;
      const sample = ids.length === 1 ? await this.sampleRoot(ids[0], sampleSize) : await this.sampleSub(unit, sampleSize);
      this.samples.set(unit, sample);
      const bytes = sample.docs.length
        ? Math.round(sample.docs.reduce((n, d) => n + Buffer.byteLength(JSON.stringify(d.fields ?? {})), 0) / sample.docs.length)
        : null;
      units.push({
        name: unit,
        ...(parentUnit(unit) ? { namespace: parentUnit(unit)! } : {}),
        kind: ids.length === 1 ? 'collection' : 'subcollection',
        estimatedRows: sample.estimatedRows,
        estimatedBytes: bytes !== null && sample.estimatedRows !== null ? bytes * sample.estimatedRows : null,
      });

      // Subcollections: listed under a few sampled documents of this collection.
      const probes = sample.docs.slice(0, SUBCOLLECTION_PROBES);
      const found = new Set<string>();
      for (const d of probes) {
        for (const sub of await this.client.listCollectionIds(relativeDocumentPath(d.name), MAX_UNITS)) found.add(sub);
      }
      if (found.size && ids.length >= MAX_COLLECTION_LEVELS) {
        deeperSkipped = true;
        continue;
      }
      for (const sub of [...found].sort()) {
        const child = `${unit}/{}/${sub}`;
        if (unitCollections(child) && !queue.includes(child) && !this.samples.has(child)) queue.push(child);
      }
    }

    this.notes.push(
      `Subcollections are found by looking under up to ${SUBCOLLECTION_PROBES} sampled documents of each collection; a subcollection that only exists under other documents is not listed.`,
    );
    if (deeperSkipped) {
      this.notes.push(`Subcollections more than ${MAX_COLLECTION_LEVELS} levels deep are not migrated.`);
    }
    const notMigrated: NotMigratedEntry[] = [{ ...SECURITY_RULES_NOT_MIGRATED }];
    if (deeperSkipped) {
      notMigrated.push({
        kind: 'subcollection',
        count: 1,
        reason: `Subcollections more than ${MAX_COLLECTION_LEVELS} levels deep are not migrated.`,
      });
    }
    this.catalog = { units, notMigrated };
    return this.catalog;
  }

  private async sampleRoot(collectionId: string, sampleSize: number): Promise<UnitSample> {
    const { documents: docs } = await this.client.queryPage(undefined, collectionId, { pageSize: sampleSize });
    let estimatedRows: number | null = null;
    let countMethod: SourceCount['method'] = 'unavailable';
    try {
      estimatedRows = await this.client.count(undefined, collectionId);
      if (estimatedRows !== null) countMethod = 'exact';
    } catch (err) {
      if (!(err instanceof SourceError)) throw err;
    }
    return { docs, estimatedRows, countMethod };
  }

  /** A subcollection sampled under the parent documents that were sampled for its parent unit. */
  private async sampleSub(unit: string, sampleSize: number): Promise<UnitSample> {
    const parent = parentUnit(unit)!;
    const collectionId = unit.split('/').pop()!;
    const parentSample = this.samples.get(parent);
    const parents = (parentSample?.docs ?? []).slice(0, SUBCOLLECTION_PROBES);
    const docs: FirestoreDocument[] = [];
    let holders = 0;
    let counted = 0;
    let countable = true;
    for (const p of parents) {
      const { documents: under } = await this.client.queryPage(relativeDocumentPath(p.name), collectionId, { pageSize: sampleSize });
      if (under.length) holders++;
      docs.push(...under.slice(0, Math.max(0, sampleSize - docs.length)));
      if (countable) {
        try {
          const n = await this.client.count(relativeDocumentPath(p.name), collectionId);
          if (n === null) countable = false;
          else counted += n;
        } catch (err) {
          if (!(err instanceof SourceError)) throw err;
          countable = false;
        }
      }
    }
    // Average per probed parent, times the parents the parent unit is thought to hold.
    const parentRows = parentSample?.estimatedRows ?? null;
    const estimatedRows =
      countable && parents.length && parentRows !== null ? Math.round((counted / parents.length) * parentRows) : null;
    return { docs, estimatedRows, countMethod: estimatedRows === null ? 'unavailable' : 'estimated', probedParents: holders };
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
      const docs = sample?.docs ?? [];
      sampled[u.name] = docs.length;
      if (u.estimatedRows !== null) {
        rows += u.estimatedRows;
        rowsKnown = true;
      }
      if (u.estimatedBytes !== null) {
        bytes += u.estimatedBytes;
        bytesKnown = true;
      }
      const target = names.get(u.name)!;
      this.sampleFindings(u.name, target, docs, notMigrated);
      const parent = parentUnit(u.name);
      return {
        source: u.name,
        as: 'collection' as const,
        target,
        ...(parent ? { parent: { unit: parent, path: FIRESTORE_PARENT_FIELD } } : {}),
        fields: inferFields(docs),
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
  private sampleFindings(unit: string, target: string, docs: FirestoreDocument[], out: NotMigratedEntry[]): void {
    let limits = 0;
    let keys = 0;
    const unknown = new Set<string>();
    let bigIntegers = 0;
    for (const d of docs) {
      const m = mapDocument(this.projectId, d);
      if (documentLimitViolation(m.record.data)) limits++;
      else if (findUnsafeKey(m.record.data) !== null) keys++;
      for (const i of m.issues) {
        if (i.kind === 'unknown-type') unknown.add(i.type ?? 'unknown');
        if (i.kind === 'integer') bigIntegers++;
      }
    }
    const of = `of ${docs.length} sampled`;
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
        if (page.length) yield { unit, documents: page };
        if (page.length < res.pageSize) return;
        after = page[page.length - 1].name;
      }
    }
    for await (const parent of this.documentPaths(parentUnit(unit)!)) {
      let after: string | undefined;
      let read = 0;
      for (;;) {
        const res = await this.client.queryPage(parent, collectionId, { pageSize: opts.pageSize, startAfterName: after });
        const page = res.documents;
        read += page.length;
        const last = page.length < res.pageSize;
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
        if (page.length || parentCount) yield { unit, documents: page, ...(parentCount ? { parentCount } : {}) };
        if (last) break;
        after = page[page.length - 1].name;
      }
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
  }
}

/** Field paths, their types and how often they occur, from a sample (depth ≤ 8, at most MAX_PROPOSED_FIELDS). */
export function inferFields(docs: FirestoreDocument[]): ProposedField[] {
  const seen = new Map<string, { types: Set<ProposedFieldType>; docs: Set<number>; references?: string }>();
  const visit = (v: FirestoreValue, path: string, docIndex: number, depth: number) => {
    if (depth > 8) return;
    const t = proposedType(v);
    const e = seen.get(path) ?? { types: new Set(), docs: new Set() };
    e.types.add(t);
    e.docs.add(docIndex);
    if (t === 'reference' && typeof v.referenceValue === 'string') {
      const rel = relativeDocumentPath(v.referenceValue).split('/');
      e.references = rel.slice(0, -1).map((s, i) => (i % 2 === 1 ? '{}' : s)).join('/');
    }
    seen.set(path, e);
    if (t === 'object') {
      for (const [k, child] of Object.entries(v.mapValue?.fields ?? {})) visit(child as FirestoreValue, `${path}.${k}`, docIndex, depth + 1);
    } else if (t === 'array') {
      for (const item of v.arrayValue?.values ?? []) visit(item, `${path}[]`, docIndex, depth + 1);
    }
  };
  docs.forEach((d, i) => {
    for (const [k, v] of Object.entries(d.fields ?? {})) visit(v, k, i, 2);
  });
  return [...seen.entries()]
    .map(([path, e]) => ({
      path,
      types: [...e.types].sort(),
      presence: docs.length ? Math.round((e.docs.size / docs.length) * 100) / 100 : 0,
      ...(e.references ? { references: e.references } : {}),
    }))
    .sort((a, b) => b.presence - a.presence || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_PROPOSED_FIELDS);
}

/** The Firestore source kind: a service account in, a read-only session out. */
export class FirestoreSource implements MigrationSource<ServiceAccountCredentials> {
  readonly kind = 'firestore' as const;
  readonly target = 'NOSQL' as const;
  readonly requiresProposal = true;

  /** Opens a session: a token is fetched right away, so bad credentials fail here. */
  async open(creds: ServiceAccountCredentials, dial: SafeDialer, opts: FirestoreOpenOptions = {}): Promise<FirestoreSession> {
    const fetchFn = fixedHostFetch(opts.transport ?? dial.fetch({ maxResponseBytes: MAX_RESPONSE_BYTES }));
    const tokens = new GoogleTokenProvider(creds, fetchFn);
    await tokens.get();
    const client = new FirestoreClient(fetchFn, tokens, creds.projectId, {
      isCancelled: opts.isCancelled,
      sleep: opts.sleep,
      maxAttempts: opts.maxAttempts,
      baseDelayMs: opts.baseDelayMs,
    });
    return new FirestoreSession(creds.projectId, client, tokens, creds.privateKey);
  }
}
