/**
 * Before/after state of a few high-value domain entities, for the audit log's
 * `changes` field (#188).
 *
 * The access log knew a request was `PATCH /api/projects/:id`, but not what it
 * changed. For the routes below the interceptor loads the entity's state just
 * before the handler runs and again after it succeeded, and records the
 * difference. Every loader is one indexed read by primary or unique key and
 * selects only fields that are safe to show (never hashes, keys or
 * passwords); the redaction in `audit-redact.ts` is a second net on top.
 *
 * Routes not listed here are recorded as before: no state, no diff.
 */

export type SnapshotState = Record<string, unknown> | null;

/** The slice of PrismaClient the loaders use; tests pass a stub. */
export interface SnapshotDb {
  project: { findUnique(args: any): Promise<any> };
  platformApiToken: { findUnique(args: any): Promise<any> };
  projectSecretKey: { findFirst(args: any): Promise<any> };
  teamMember: { findUnique(args: any): Promise<any> };
  team: { findUnique(args: any): Promise<any> };
  storagePolicy: { findMany(args: any): Promise<any[]> };
  storageBucketLimit: { findUnique(args: any): Promise<any> };
  projectAuthConfig: { findUnique(args: any): Promise<any> };
}

export interface SnapshotRule {
  /** Stable entity name recorded next to the diff. */
  entity: string;
  methods: string[];
  /** Runs on the path segments after `/api`; returns the loader's key or null for no match. */
  match: (p: string[]) => Record<string, string> | null;
  load: (db: SnapshotDb, key: Record<string, string>) => Promise<SnapshotState>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (s: string | undefined): s is string => !!s && UUID.test(s);

function segments(path: string): string[] {
  const parts = (path || '').split('?')[0].split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  return parts[0] === 'api' ? parts.slice(1) : parts;
}

const PROJECT_SETTINGS_SELECT = {
  name: true,
  description: true,
  folderId: true,
  status: true,
  storageAuthz: true,
  supabaseCompat: true,
  tags: { select: { tagId: true } },
};

export const SNAPSHOT_RULES: SnapshotRule[] = [
  {
    // Project settings: name, description, folder, tags.
    entity: 'project',
    methods: ['PATCH'],
    match: (p) => (p[0] === 'projects' && p.length === 2 && isId(p[1]) ? { projectId: p[1] } : null),
    load: async (db, k) => {
      const row = await db.project.findUnique({ where: { id: k.projectId }, select: PROJECT_SETTINGS_SELECT });
      if (!row) return null;
      const { tags, ...rest } = row;
      return { ...rest, tagIds: Array.isArray(tags) ? tags.map((t: any) => t.tagId).sort() : [] };
    },
  },
  {
    // Account API tokens: rename, scope change, roll, revoke.
    entity: 'api_token',
    methods: ['PATCH', 'POST', 'DELETE'],
    match: (p) => {
      if (p[0] !== 'account' || p[1] !== 'api-tokens' || !isId(p[2])) return null;
      if (p.length === 3) return { tokenId: p[2] };
      if (p.length === 4 && p[3] === 'roll') return { tokenId: p[2] };
      return null;
    },
    load: (db, k) =>
      db.platformApiToken.findUnique({
        where: { id: k.tokenId },
        select: { name: true, tokenPrefix: true, scopes: true, status: true, expiresAt: true, teamId: true },
      }),
  },
  {
    // Project secret keys: revoke.
    entity: 'project_secret_key',
    methods: ['DELETE'],
    match: (p) =>
      p[0] === 'projects' && isId(p[1]) && p[2] === 'api-keys' && p[3] === 'secret' && isId(p[4]) && p.length === 5
        ? { projectId: p[1], keyId: p[4] }
        : null,
    load: (db, k) =>
      db.projectSecretKey.findFirst({
        where: { id: k.keyId, projectId: k.projectId },
        select: { name: true, prefix: true, last4: true, revokedAt: true },
      }),
  },
  {
    // Team members: role change, removal.
    entity: 'team_member',
    methods: ['PATCH', 'DELETE'],
    match: (p) => {
      if (p[0] !== 'teams' || !isId(p[1]) || p[2] !== 'members' || !isId(p[3])) return null;
      if (p.length === 4 || (p.length === 5 && p[4] === 'role')) return { teamId: p[1], userId: p[3] };
      return null;
    },
    load: (db, k) =>
      db.teamMember.findUnique({
        where: { teamId_userId: { teamId: k.teamId, userId: k.userId } },
        select: { userId: true, role: true },
      }),
  },
  {
    // Team security settings.
    entity: 'team_security',
    methods: ['PATCH'],
    match: (p) => (p[0] === 'teams' && isId(p[1]) && p[2] === 'security' && p.length === 3 ? { teamId: p[1] } : null),
    load: (db, k) => db.team.findUnique({ where: { id: k.teamId }, select: { requireMfa: true } }),
  },
  {
    // Storage bucket access rules (one row per path prefix).
    entity: 'storage_bucket_policy',
    methods: ['PUT', 'DELETE'],
    match: (p) =>
      p[0] === 'projects' && isId(p[1]) && p[2] === 'storage' && p[3] === 'buckets' && p[4] && p[5] === 'policy' && p.length === 6
        ? { projectId: p[1], bucket: p[4] }
        : null,
    load: async (db, k) => {
      const rows = await db.storagePolicy.findMany({
        where: { projectId: k.projectId, bucket: k.bucket },
        select: { pathPrefix: true, mode: true },
        orderBy: { pathPrefix: 'asc' },
      });
      const rules: Record<string, unknown> = {};
      for (const r of rows ?? []) rules[r.pathPrefix === '' ? '(whole bucket)' : `prefix:${r.pathPrefix}`] = r.mode;
      return rules;
    },
  },
  {
    // Storage bucket upload limits (the public flag lives in object storage and is not loaded).
    entity: 'storage_bucket_limits',
    methods: ['PATCH'],
    match: (p) =>
      p[0] === 'projects' && isId(p[1]) && p[2] === 'storage' && p[3] === 'buckets' && p[4] && p.length === 5
        ? { projectId: p[1], bucket: p[4] }
        : null,
    load: async (db, k) => {
      const row = await db.storageBucketLimit.findUnique({
        where: { projectId_bucket: { projectId: k.projectId, bucket: k.bucket } },
        select: { fileSizeLimit: true, allowedMimeTypes: true },
      });
      return row
        ? { fileSizeLimit: row.fileSizeLimit == null ? null : String(row.fileSizeLimit), allowedMimeTypes: row.allowedMimeTypes ?? [] }
        : { fileSizeLimit: null, allowedMimeTypes: [] };
    },
  },
  {
    // End-user auth configuration. Secret fields are reported as "changed", never by value.
    entity: 'auth_config',
    methods: ['PUT', 'PATCH'],
    match: (p) => (p[0] === 'projects' && isId(p[1]) && p[2] === 'auth' && p[3] === 'config' && p.length === 4 ? { projectId: p[1] } : null),
    load: async (db, k) => {
      const row = await db.projectAuthConfig.findUnique({ where: { projectId: k.projectId } });
      if (!row) return null;
      const { id: _id, projectId: _p, createdAt: _c, updatedAt: _u, ...rest } = row;
      return rest;
    },
  },
];

export interface MatchedSnapshot {
  rule: SnapshotRule;
  key: Record<string, string>;
}

/** The snapshot rule for a request, or null when the route has none. */
export function matchSnapshotRule(method: string, path: string): MatchedSnapshot | null {
  const m = (method || '').toUpperCase();
  const parts = segments(path);
  for (const rule of SNAPSHOT_RULES) {
    if (!rule.methods.includes(m)) continue;
    const key = rule.match(parts);
    if (key) return { rule, key };
  }
  return null;
}

/**
 * Loads one state; never throws and never takes longer than `timeoutMs`
 * (a slow read must not hold up the request). `undefined` = unknown (failed
 * or timed out), null = the entity does not exist.
 */
export async function loadSnapshot(
  db: SnapshotDb,
  matched: MatchedSnapshot,
  timeoutMs = 300,
): Promise<SnapshotState | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      matched.rule.load(db, matched.key).then((s) => (s ?? null) as SnapshotState),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
