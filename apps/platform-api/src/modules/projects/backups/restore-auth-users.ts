import { randomUUID } from 'crypto';
import type { ImportedRealmUser, ImportedRealmUserResult } from '../../auth/keycloak-admin.service';
import { KeycloakUnavailableError, isKeycloakUnavailable } from '../../../common/auth/keycloak-resilience';

/**
 * Users of a backup archive (`auth/users.json`) back into a project's realm, as they were: the
 * same id (rows, foreign keys and row-level policies name it), blocked accounts still blocked,
 * unconfirmed addresses still unconfirmed, phone number and metadata kept.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 100;
const DEFAULT_APP_METADATA = { provider: 'email', providers: ['email'] };

export interface AuthUsersRestoreResult {
  /** Created now, `newIds` of them included. */
  restored: number;
  /** Created under another id, because the one in the backup is taken or not usable. */
  newIds: number;
  /** Restored blocked, as they were in the source project. */
  disabled: number;
  /** Already in the project and left alone, `otherIds` of them included. */
  existing: string[];
  /** Already in the project under an id other than the backup's. */
  otherIds: number;
  failed: string[];
}

export interface AuthUsersRestoreDeps {
  importUsers: (users: ImportedRealmUser[]) => Promise<ImportedRealmUserResult[]>;
  wait?: (ms: number) => Promise<void>;
  /** Called for every user restored with a ban that ends, so it is lifted then. */
  banEndsAt?: (userId: string, at: number) => Promise<void>;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** The end of a ban, over by now or not; null when the archive names none. */
const banEndOf = (u: Record<string, unknown>): number | null => {
  const at = u.enabled === false ? Date.parse(text(u.bannedUntil)) : NaN;
  return Number.isFinite(at) ? at : null;
};
const document = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** One entry of the archive as the realm takes it; null without an e-mail address. The file is uploaded, so nothing in it is trusted to have the right type. */
export function archivedUser(entry: unknown): { user: ImportedRealmUser; keptId: boolean } | null {
  const u = document(entry);
  const email = text(u?.email);
  if (!u || !email) return null;
  const local = email.split('@')[0] || 'user';
  const id = text(u.id);
  const keptId = UUID_RE.test(id);
  const phone = text(u.phoneNumber);
  const created = Number(u.createdTimestamp);
  const banEnds = banEndOf(u);
  const banOver = banEnds !== null && banEnds <= Date.now();
  return {
    keptId,
    user: {
      id: keptId ? id.toLowerCase() : randomUUID(),
      username: (text(u.username) || email).toLowerCase(),
      email,
      // The realm's user profile requires both names; an empty one makes the sign-in fail.
      firstName: text(u.firstName) || local,
      lastName: text(u.lastName) || local,
      // A ban that ended while the backup lay there is over.
      enabled: u.enabled !== false || banOver,
      // Read by policies as proof of the address, so only what the source had confirmed.
      emailVerified: u.emailVerified === true,
      ...(Number.isSafeInteger(created) && created > 0 ? { createdTimestamp: created } : {}),
      attributes: {
        app_metadata: [JSON.stringify(document(u.app_metadata) ?? DEFAULT_APP_METADATA)],
        user_metadata: [JSON.stringify(document(u.user_metadata) ?? {})],
        ...(phone ? { phoneNumber: [phone], phoneVerified: [String(u.phoneVerified === true)] } : {}),
        ...(u.isAnonymous === true ? { is_anonymous: ['true'] } : {}),
        ...(banEnds !== null && !banOver ? { banned_until: [new Date(banEnds).toISOString()] } : {}),
      },
    },
  };
}

const statusOf = (err: any): number | undefined => err?.response?.status ?? err?.status;

export async function restoreArchivedUsers(entries: unknown[], deps: AuthUsersRestoreDeps): Promise<AuthUsersRestoreResult> {
  const out: AuthUsersRestoreResult = { restored: 0, newIds: 0, disabled: 0, existing: [], otherIds: 0, failed: [] };
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** Waits out a sign-in service that is briefly away; after three tries the caller hears about it. */
  const send = async (users: ImportedRealmUser[]): Promise<ImportedRealmUserResult[]> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await deps.importUsers(users);
      } catch (err) {
        if (!isKeycloakUnavailable(err) || attempt >= 3) throw err;
        await wait(Math.min(30_000, Math.max(1, (err as KeycloakUnavailableError).retryAfterSeconds) * 1000));
      }
    }
  };

  const list: Array<{ user: ImportedRealmUser; keptId: boolean }> = [];
  for (const entry of entries) {
    const parsed = archivedUser(entry);
    if (parsed) list.push(parsed);
    else out.failed.push(text(document(entry)?.username) || '(no e-mail address)');
  }

  const record = async (batch: typeof list, results: ImportedRealmUserResult[]) => {
    const byName = new Map(results.map((r) => [r.username.toLowerCase(), r]));
    for (const { user, keptId } of batch) {
      const result = byName.get(user.username);
      if (!result) out.failed.push(user.email);
      else if (result.action === 'ADDED') {
        out.restored++;
        if (!keptId) out.newIds++;
        if (!user.enabled) out.disabled++;
        const until = user.attributes?.banned_until?.[0];
        if (until) await deps.banEndsAt?.(result.id ?? user.id, Date.parse(until));
      } else {
        out.existing.push(user.email);
        if (!keptId || result.id !== user.id) out.otherIds++;
      }
    }
  };

  let away = false;
  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    if (away) {
      out.failed.push(...batch.map((b) => b.user.email));
      continue;
    }
    try {
      await record(batch, await send(batch.map((b) => b.user)));
      continue;
    } catch (err) {
      away = isKeycloakUnavailable(err);
    }
    // The realm takes a batch as a whole or not at all, so one bad user is found one by one.
    for (const item of batch) {
      if (away) {
        out.failed.push(item.user.email);
        continue;
      }
      try {
        await record([item], await send([item.user]));
      } catch (err) {
        away = isKeycloakUnavailable(err);
        if (away || statusOf(err) !== 409) {
          out.failed.push(item.user.email);
          continue;
        }
        // User ids are unique across every project of the platform: the source project, still
        // there, has this one. The account is worth having under a new id; the caller says so.
        const renamed = { user: { ...item.user, id: randomUUID() }, keptId: false };
        try {
          await record([renamed], await send([renamed.user]));
        } catch (again) {
          away = isKeycloakUnavailable(again);
          out.failed.push(item.user.email);
        }
      }
    }
  }
  return out;
}

/** What the person restoring has to know about their users: one line per cause, never one per user (#617). */
export function authUserRestoreWarnings(r: AuthUsersRestoreResult): string[] {
  const out: string[] = [];
  if (r.newIds > 0) {
    out.push(
      `${r.newIds} auth user(s) received a new id, because the id in the backup is already used by another project (usually the one this backup was taken from) or is missing. Rows and policies that name the old id do not match these users until you update them.`,
    );
  }
  if (r.disabled > 0) out.push(`${r.disabled} auth user(s) were blocked in the source project and are blocked here too.`);
  if (r.existing.length > 0) {
    out.push(`${r.existing.length} auth user(s) skipped because they already exist in the project.`);
  }
  if (r.otherIds > 0) {
    out.push(
      `${r.otherIds} of the auth user(s) that already exist have a different id here than in the backup, so restored rows that name the old id do not match them.`,
    );
  }
  if (r.failed.length > 0) {
    out.push(`${r.failed.length} auth user(s) could not be restored; see the project activity log or create them again.`);
  }
  return out;
}
