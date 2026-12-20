import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * Per-channel access rules for broadcast and presence (#437).
 *
 * Stored in `Project.modules.realtime_channel_access` (an existing JSON column; no schema change):
 *
 *   { "enabled": true,
 *     "default": { "join": [...], "send": [...], "presence": [...] },   // optional
 *     "rules": [ { "pattern": "broadcast:private-*", "join": ["service","authenticated"], ... } ] }
 *
 * Absent, or `enabled` anything but `true`: the switch is off and realtime behaves exactly as before
 * (any key may listen to and send on any broadcast channel, and be a presence member anywhere).
 *
 * With the switch on, each check takes the FIRST rule (in list order) whose pattern matches the full
 * channel name (`broadcast:room-1`, `table:orders`), else `default`, else CONSERVATIVE_DEFAULT.
 * Who: `service` (the service key), `authenticated` (anon key plus a verified user token) and `anon`.
 * What:
 *  - `join`     listen to a `broadcast:` channel (its broadcasts and its presence frames). Table and
 *               collection channels are governed by row level security and the realtime bindings.
 *  - `send`     post a broadcast to a `broadcast:` channel.
 *  - `presence` be a presence member (`presence=<key>`) of a channel, of any kind.
 *
 * Patterns are not regular expressions: letters, digits and `_ . : -`, plus up to MAX_PATTERN_STARS
 * `*` wildcards (any run of characters), matched by a linear-time matcher.
 *
 * Letter case (#587): channel names are delivered case-sensitively (`room-a` and `ROOM-A` are two
 * channels), but a rule written for `broadcast:private-*` also governs `broadcast:PRIVATE-X`. A
 * check is decided twice, once by the first rule matching with case and once by the first rule
 * matching without it, and passes only when both allow. So a case variant can never escape a rule,
 * and folding case never lets a channel through that the exact-case rules refused.
 */

export const CHANNEL_ACCESS_MODULE_KEY = 'realtime_channel_access';
export const CHANNEL_ACTORS = ['service', 'authenticated', 'anon'] as const;
export const CHANNEL_ACTIONS = ['join', 'send', 'presence'] as const;
export type ChannelActor = (typeof CHANNEL_ACTORS)[number];
export type ChannelAction = (typeof CHANNEL_ACTIONS)[number];

export const MAX_CHANNEL_RULES = 50;
export const MAX_PATTERN_LENGTH = 140;
export const MAX_PATTERN_STARS = 3;
const PATTERN_CHARS_RE = /^[A-Za-z0-9_.:*-]+$/;
const PATTERN_KINDS = ['broadcast', 'table', 'collection'];

export type ChannelAccess = Record<ChannelAction, ChannelActor[]>;
export interface ChannelRule extends ChannelAccess {
  pattern: string;
}
export interface ChannelAccessSettings {
  enabled: boolean;
  /** Absent: CONSERVATIVE_DEFAULT applies to channels no rule matches. */
  default?: ChannelAccess;
  rules: ChannelRule[];
}

/**
 * Channels no rule matches, when the switch is on and no `default` is stored: everyone may listen,
 * the anon key alone may neither send broadcasts nor be a presence member.
 */
export const CONSERVATIVE_DEFAULT: Readonly<ChannelAccess> = Object.freeze({
  join: ['service', 'authenticated', 'anon'],
  send: ['service', 'authenticated'],
  presence: ['service', 'authenticated'],
}) as Readonly<ChannelAccess>;

/** Who a request or subscriber is, from the key it used and the role ApiKeyGuard resolved. */
export function channelActorOf(p: { role?: string; dbRole?: string }): ChannelActor {
  if (p.role === 'service' || p.dbRole === 'service_role') return 'service';
  if (p.dbRole === 'authenticated') return 'authenticated';
  return 'anon';
}

/**
 * `*` matches any run of characters (also none); everything else matches itself, case-sensitively
 * unless `ignoreCase`. Greedy with one backtrack point: O(pattern × name) at worst, both bounded by
 * the length limits.
 */
export function channelPatternMatches(pattern: string, name: string, ignoreCase = false): boolean {
  if (ignoreCase) {
    pattern = pattern.toLowerCase();
    name = name.toLowerCase();
  }
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && pattern[p] !== '*' && pattern[p] === name[n]) {
      p++;
      n++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = n;
    } else if (star >= 0) {
      p = star + 1;
      n = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Why a pattern is refused (null = fine). */
export function channelPatternProblem(pattern: unknown): string | null {
  if (typeof pattern !== 'string' || pattern.length === 0) return 'pattern must be a non-empty string';
  if (pattern.length > MAX_PATTERN_LENGTH) return `pattern must be at most ${MAX_PATTERN_LENGTH} characters`;
  if (!PATTERN_CHARS_RE.test(pattern)) {
    return `${JSON.stringify(pattern)}: use letters, digits, _ . : - and * (patterns are not regular expressions)`;
  }
  const stars = pattern.split('*').length - 1;
  if (stars > MAX_PATTERN_STARS) return `${JSON.stringify(pattern)}: at most ${MAX_PATTERN_STARS} * wildcards`;
  if (pattern.includes('**')) return `${JSON.stringify(pattern)}: ** is the same as *; use one`;
  if (pattern === '*') return null;
  const i = pattern.indexOf(':');
  const kind = i > 0 ? pattern.slice(0, i) : '';
  if (!PATTERN_KINDS.includes(kind) || pattern.length === i + 1) {
    return `${JSON.stringify(pattern)}: start with broadcast:, table: or collection: and a name (e.g. broadcast:room-*), or use * alone`;
  }
  // A stream names a table or collection without its schema, so `table:public.orders` would never match:
  // such a pattern is normalised first (normalizeChannelPattern); any other schema, or a character a
  // table name cannot hold, is refused. On these channels a rule decides presence only; rows follow
  // row level security.
  if (kind !== 'broadcast' && !TABLE_PATTERN_NAME_RE.test(pattern.slice(i + 1))) {
    return `${JSON.stringify(pattern)}: ${kind} names are letters, digits and _ without a schema (e.g. ${kind}:orders or ${kind}:audit_*); on these channels a rule decides presence only, rows follow row level security`;
  }
  return null;
}

const TABLE_PATTERN_NAME_RE = /^[A-Za-z0-9_*]+$/;

/** `table:public.x` → `table:x`, `collection:nosql.x` → `collection:x`, as the stream names them. */
export function normalizeChannelPattern(pattern: unknown): unknown {
  if (typeof pattern !== 'string') return pattern;
  if (pattern.startsWith('table:public.')) return `table:${pattern.slice('table:public.'.length)}`;
  if (pattern.startsWith('collection:nosql.')) return `collection:${pattern.slice('collection:nosql.'.length)}`;
  return pattern;
}

function actorList(raw: unknown, where: string): ChannelActor[] {
  if (!Array.isArray(raw)) throw new BadRequestException(`${where} must be a list of "service", "authenticated", "anon"`);
  const out: ChannelActor[] = [];
  for (const x of raw) {
    if (!(CHANNEL_ACTORS as readonly unknown[]).includes(x)) {
      throw new BadRequestException(`${where}: unknown role ${JSON.stringify(x)} (use "service", "authenticated", "anon")`);
    }
    if (!out.includes(x as ChannelActor)) out.push(x as ChannelActor);
  }
  return out;
}

function accessOf(raw: unknown, where: string, allowPattern = false): ChannelAccess {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException(`${where} must be an object with join, send and presence lists`);
  }
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) {
    if (!(allowPattern && k === 'pattern') && !(CHANNEL_ACTIONS as readonly string[]).includes(k)) {
      throw new BadRequestException(`${where}: unknown field ${JSON.stringify(k)} (use join, send, presence)`);
    }
  }
  return {
    join: actorList(r.join, `${where}.join`),
    send: actorList(r.send, `${where}.send`),
    presence: actorList(r.presence, `${where}.presence`),
  };
}

/** The admin API's input, validated: what is stored. 400 on anything not understood. */
export function parseChannelAccessInput(body: unknown): ChannelAccessSettings {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Send { "enabled": true|false, "default"?: {...}, "rules"?: [...] }');
  }
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) {
    if (k !== 'enabled' && k !== 'default' && k !== 'rules') {
      throw new BadRequestException(`unknown field ${JSON.stringify(k)} (use enabled, default, rules)`);
    }
  }
  if (typeof b.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
  const out: ChannelAccessSettings = { enabled: b.enabled, rules: [] };
  if (b.default !== undefined && b.default !== null) out.default = accessOf(b.default, 'default');
  if (b.rules !== undefined && b.rules !== null) {
    if (!Array.isArray(b.rules)) throw new BadRequestException('rules must be a list');
    if (b.rules.length > MAX_CHANNEL_RULES) throw new BadRequestException(`At most ${MAX_CHANNEL_RULES} rules`);
    const seen = new Set<string>();
    b.rules.forEach((raw, i) => {
      const pattern = normalizeChannelPattern((raw as { pattern?: unknown } | null)?.pattern);
      const problem = channelPatternProblem(pattern);
      if (problem) throw new BadRequestException(`rules[${i}]: ${problem}`);
      if (seen.has(pattern as string)) throw new BadRequestException(`rules[${i}]: pattern ${JSON.stringify(pattern)} is listed twice`);
      seen.add(pattern as string);
      out.rules.push({ pattern: pattern as string, ...accessOf(raw, `rules[${i}]`, true) });
    });
  }
  return out;
}

/** Stored value → settings, read leniently (an unreadable rule is skipped). Never throws. */
export function channelAccessFromStored(raw: unknown): ChannelAccessSettings {
  const off: ChannelAccessSettings = { enabled: false, rules: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return off;
  const r = raw as Record<string, unknown>;
  const lenient = (x: unknown): ChannelAccess | undefined => {
    try {
      return accessOf(x, 'x', true);
    } catch {
      return undefined;
    }
  };
  const out: ChannelAccessSettings = { enabled: r.enabled === true, rules: [] };
  const def = r.default !== undefined ? lenient(r.default) : undefined;
  if (def) out.default = def;
  if (Array.isArray(r.rules)) {
    for (const x of r.rules.slice(0, MAX_CHANNEL_RULES)) {
      const pattern = normalizeChannelPattern((x as { pattern?: unknown } | null)?.pattern);
      if (channelPatternProblem(pattern)) continue;
      const access = lenient(x);
      if (access) out.rules.push({ pattern: pattern as string, ...access });
    }
  }
  return out;
}

/** The settings in force for a `Project.modules` value; null when the switch is off. */
export function channelAccessFromModules(modules: unknown): ChannelAccessSettings | null {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return null;
  const s = channelAccessFromStored((modules as Record<string, unknown>)[CHANNEL_ACCESS_MODULE_KEY]);
  return s.enabled ? s : null;
}

/** Does `action` on `channel` need a decision at all? */
function governed(action: ChannelAction, channel: string): boolean {
  if (action === 'presence') return true;
  return channel.startsWith('broadcast:');
}

/**
 * May `actor` do `action` on `channel` (full name, e.g. `broadcast:room-1`)?
 * `settings` null (switch off) allows everything, as before the rules existed.
 */
export function channelAllows(
  settings: ChannelAccessSettings | null | undefined,
  actor: ChannelActor,
  action: ChannelAction,
  channel: string,
): boolean {
  if (!settings?.enabled) return true;
  if (!governed(action, channel)) return true;
  // #587: both the exact-case and the case-folded first match must allow (see the header).
  const decide = (ignoreCase: boolean): boolean => {
    const rule = settings.rules.find((r) => channelPatternMatches(r.pattern, channel, ignoreCase));
    const access = rule ?? settings.default ?? CONSERVATIVE_DEFAULT;
    return access[action].includes(actor);
  };
  return decide(false) && decide(true);
}

/** The first channel of `channels` that `actor` may not `action`, or undefined. */
export function firstDenied(
  settings: ChannelAccessSettings | null | undefined,
  actor: ChannelActor,
  action: ChannelAction,
  channels: Iterable<string>,
): string | undefined {
  if (!settings?.enabled) return undefined;
  for (const c of channels) {
    if (c === '*') continue;
    if (!channelAllows(settings, actor, action, c)) return c;
  }
  return undefined;
}

const VERB: Record<ChannelAction, string> = {
  join: 'listen to',
  send: 'send broadcasts to',
  presence: 'be a presence member of',
};
const WHO: Record<ChannelActor, string> = {
  service: 'The service key',
  authenticated: 'A signed-in user',
  anon: 'The anon key without a signed-in user',
};

/** The 403 a refused join, send or track answers. */
export function channelForbidden(actor: ChannelActor, action: ChannelAction, channel: string): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'CHANNEL_FORBIDDEN',
    channel,
    action,
    message: `${WHO[actor]} may not ${VERB[action]} ${channel} (the project's channel access rules).`,
  });
}

/** What the admin API shows: the stored settings plus the default in force and the limits. */
export function channelAccessView(settings: ChannelAccessSettings) {
  return {
    enabled: settings.enabled,
    default: settings.default ?? null,
    effectiveDefault: settings.default ?? { ...CONSERVATIVE_DEFAULT },
    rules: settings.rules,
    limits: { maxRules: MAX_CHANNEL_RULES, maxPatternLength: MAX_PATTERN_LENGTH, maxWildcards: MAX_PATTERN_STARS },
  };
}
