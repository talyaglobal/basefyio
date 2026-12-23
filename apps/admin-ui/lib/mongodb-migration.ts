/**
 * The MongoDB source on the migration screen: the connection form (held in memory only, never stored), the request
 * bodies built from it, the `user@hosts/database` text the console may show (never the password), and the
 * console lines for the validation, the plan and the report. Like the other document source it has a proposal
 * step: the collections and their mapping are approved before Start.
 */
import type { Translator } from '@/lib/i18n/translator';
import { certificateLine, knownFigures, type ConsoleEntry, type ConsoleTranslator } from './migration-console';
import type { ImportProgressData, MigrationProposal, MongoConnectionInput, MongoImportRequest, MongoValidateResult } from './types';
import { documentPlanLines, firestoreResultLines, formatBytes, notMigratedLines, type ProposalSummary } from './firestore-migration';

/** Largest CA certificate and connection string the server takes. */
export const MAX_MONGO_CA_BYTES = 16 * 1024;
export const MAX_MONGO_CONNECTION_STRING = 4096;

/** What the person typed. The connection string holds the password: it is a secret. */
export interface MongoForm {
  connectionString: string;
  /** The database to copy; empty means the one in the string's path. */
  database: string;
  trustCertificate: boolean;
  caCertificate: string;
}

export const EMPTY_MONGO_FORM: MongoForm = { connectionString: '', database: '', trustCertificate: false, caCertificate: '' };

const SCHEME = /^mongodb(?:\+srv)?:\/\//i;
/** Scheme, authority (user info and hosts), path database: the same split the server makes. */
const PARTS = /^(mongodb(?:\+srv)?):\/\/([^/?#]*)(?:\/([^?#]*))?/i;

/** The database the run will copy: the field, else the string's path (not `admin`, which is only where sign-in happens). */
export function mongoDatabase(form: MongoForm): string {
  const given = form.database.trim();
  if (given) return given;
  const m = PARTS.exec(form.connectionString.trim());
  const path = m?.[3] ? safeDecode(m[3]) : '';
  return path && path.toLowerCase() !== 'admin' ? path : '';
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Why the form cannot be tested yet; empty when it can. */
export function mongoConnectionProblem(form: MongoForm, t: Translator<'migrationScreen.problems'>): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_MONGO_CA_BYTES) return t('caTooLarge');
  const raw = form.connectionString.trim();
  if (!raw) return t('connectionString');
  if (raw.length > MAX_MONGO_CONNECTION_STRING) return t('mongodbTooLong');
  if (!SCHEME.test(raw)) return t('mongodbScheme');
  // No database (field or path): the test lists the databases on the server to pick one.
  return '';
}

/** The connection part of a request; the certificate options only when they are set. */
export function mongoConnectionInput(form: MongoForm): MongoConnectionInput {
  const out: MongoConnectionInput = { connectionString: form.connectionString.trim() };
  const database = form.database.trim();
  if (database) out.database = database;
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function mongoImportBody(form: MongoForm, opts: { teamId: string; name: string; proposal: MigrationProposal }): MongoImportRequest {
  return { ...mongoConnectionInput(form), teamId: opts.teamId, name: opts.name, proposal: opts.proposal };
}

interface ParsedMongo {
  user: string;
  password: string;
  hosts: string;
  srv: boolean;
}

/** The parts of a connection string, or null. The last "@" ends the user part, as on the server. */
function parseMongo(raw: string): ParsedMongo | null {
  const text = raw.trim();
  const m = PARTS.exec(text);
  if (!m) return null;
  // A password with an unencoded "/", "?" or "#" moves the credentials out of the authority: do not guess.
  if (text.slice(`${m[1]}://${m[2]}`.length).includes('@')) return null;
  const authority = m[2];
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hosts = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hosts) return null;
  const colon = userinfo.indexOf(':');
  return {
    user: safeDecode(colon >= 0 ? userinfo.slice(0, colon) : userinfo),
    password: colon >= 0 ? userinfo.slice(colon + 1) : '',
    hosts,
    srv: m[1].toLowerCase() === 'mongodb+srv',
  };
}

/**
 * `user@hosts/database`, the only form of the connection the console shows, built from the parsed parts (never by
 * cutting the password out of the text). Empty when the string cannot be read.
 */
export function mongoConnectionDisplay(form: MongoForm): string {
  const p = parseMongo(form.connectionString);
  if (!p) return '';
  const hosts = p.hosts.split(',');
  const first = `${hosts[0]}${p.srv ? ' (SRV)' : ''}${hosts.length > 1 ? ` +${hosts.length - 1}` : ''}`;
  const db = mongoDatabase(form);
  return `${p.user ? `${p.user}@` : ''}${first}${db ? `/${db}` : ''}`;
}

/** Everything the console must never print for this form: the string, the password as typed and decoded. */
export function mongoConnectionSecrets(form: MongoForm): string[] {
  const text = form.connectionString.trim();
  const out = [text];
  const p = parseMongo(text);
  if (p?.password) out.push(p.password, safeDecode(p.password));
  // A string the display does not read (an unencoded "/" in the password): everything between the user's ":"
  // and the last "@" may be the password.
  const start = text.indexOf('://');
  const at = text.lastIndexOf('@');
  if (start >= 0 && at > start) {
    const userinfo = text.slice(start + 3, at);
    const colon = userinfo.indexOf(':');
    if (colon >= 0) out.push(userinfo.slice(colon + 1), safeDecode(userinfo.slice(colon + 1)));
  }
  return [...new Set(out.filter((s) => s.trim() !== ''))];
}

/** Console lines for a tested connection. */
export function mongoValidationLines(result: MongoValidateResult, t: ConsoleTranslator): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: t('connected.serverKind', {
        address: `${result.user ? `${result.user}@` : ''}${result.member}/${result.database}`,
        version: result.version,
        kind: result.kind,
      }),
    },
    certificateLine(result.tls.verified, t),
    {
      level: 'info',
      text: t('contents.mongodb', {
        known: knownFigures(result.estimatedDocuments, result.sizeBytes),
        count: result.collectionCount,
        rows: result.estimatedDocuments ?? 0,
        size: result.sizeBytes != null ? formatBytes(result.sizeBytes) : '',
      }),
    },
  ];
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: t('tooLarge.mongodb', { size: formatBytes(result.sizeBytes), limit: formatBytes(result.maxSourceBytes) }),
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.proposal.notMigrated, t));
  out.push({ level: 'info', text: t('reviewProposal') });
  return out;
}

/** The plan written when a MongoDB run starts. */
export function mongoPlanLines(
  opts: {
    display: string;
    version?: string;
    targetName: string;
    proposal: MigrationProposal;
    summary: ProposalSummary;
    trusted: boolean;
  },
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const product = opts.version || 'MongoDB';
  const out: ConsoleEntry[] = [
    { level: 'step', text: t('plan.title') },
    { level: 'info', text: opts.display ? t('plan.sourceAt', { product, address: opts.display }) : t('plan.source', { product }) },
    ...documentPlanLines(opts, t),
    { level: 'info', text: t('plan.realtime') },
  ];
  if (opts.trusted) out.push({ level: 'warn', text: t('plan.certificateNotVerified') });
  out.push({ level: 'warn', text: t('plan.mongodbUsers') });
  return out;
}

/** The report of a MongoDB run as console lines (the document-source report). */
export function mongoResultLines(progress: ImportProgressData, t: ConsoleTranslator): ConsoleEntry[] {
  return firestoreResultLines(progress, t);
}

/** The read-only login the form suggests. */
export function readOnlyUserCommand(database: string): string {
  const db = database.trim() || '<database>';
  return `db.getSiblingDB("admin").createUser({\n  user: "basefyio_reader",\n  pwd: "…",\n  roles: [{ role: "read", db: ${JSON.stringify(db)} }]\n})`;
}
