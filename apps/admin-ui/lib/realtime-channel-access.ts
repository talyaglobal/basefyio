import type { ChannelAccess, ChannelAction, ChannelActor, ChannelRule } from './realtime-types';

/** Mirrors apps/platform-api/src/modules/realtime-data/realtime-channel-access.ts; the server decides. */
export const CHANNEL_ACTORS: ChannelActor[] = ['service', 'authenticated', 'anon'];
export const CHANNEL_ACTIONS: ChannelAction[] = ['join', 'send', 'presence'];

export const ACTOR_LABEL: Record<ChannelActor, string> = {
  service: 'Service key',
  authenticated: 'Signed-in user',
  anon: 'Anon key only',
};
export const ACTION_LABEL: Record<ChannelAction, string> = {
  join: 'Listen',
  send: 'Send broadcasts',
  presence: 'Presence member',
};

/** `table:public.x` → `table:x`, `collection:nosql.x` → `collection:x` (the server does the same). */
export function normalizeChannelPattern(pattern: string): string {
  if (pattern.startsWith('table:public.')) return `table:${pattern.slice('table:public.'.length)}`;
  if (pattern.startsWith('collection:nosql.')) return `collection:${pattern.slice('collection:nosql.'.length)}`;
  return pattern;
}

/** Why a pattern would be refused (null = fine); the server checks again. */
export function channelPatternProblem(raw: string, maxLength = 140, maxWildcards = 3): string | null {
  const pattern = normalizeChannelPattern(raw);
  if (!pattern) return 'Enter a channel pattern.';
  if (pattern.length > maxLength) return `At most ${maxLength} characters.`;
  if (!/^[A-Za-z0-9_.:*-]+$/.test(pattern)) return 'Use letters, digits, _ . : - and * only.';
  if (pattern.split('*').length - 1 > maxWildcards) return `At most ${maxWildcards} * wildcards.`;
  if (pattern.includes('**')) return 'Use a single * instead of **.';
  if (pattern === '*') return null;
  const i = pattern.indexOf(':');
  const kind = i > 0 ? pattern.slice(0, i) : '';
  if (!['broadcast', 'table', 'collection'].includes(kind) || pattern.length === i + 1) {
    return 'Start with broadcast:, table: or collection: and a name, or use * alone.';
  }
  if (kind !== 'broadcast' && !/^[A-Za-z0-9_*]+$/.test(pattern.slice(i + 1))) {
    return `Use the ${kind} name without a schema (letters, digits and _). On ${kind} channels a rule decides presence only; rows follow row level security.`;
  }
  return null;
}

/** The access with `actor` added to or removed from `action`, in the canonical order. */
export function toggleActor<T extends ChannelAccess>(access: T, action: ChannelAction, actor: ChannelActor, on: boolean): T {
  const set = new Set(access[action]);
  if (on) set.add(actor);
  else set.delete(actor);
  return { ...access, [action]: CHANNEL_ACTORS.filter((a) => set.has(a)) };
}

/** A new rule: signed-in users and the service key may do everything, the anon key nothing. */
export function newChannelRule(pattern = 'broadcast:private-*'): ChannelRule {
  return { pattern, join: ['service', 'authenticated'], send: ['service', 'authenticated'], presence: ['service', 'authenticated'] };
}

/** The confirmation a successful save shows (toast and the card's live region). */
export function channelAccessSavedMessage(enabled: boolean): string {
  return enabled ? 'Channel access saved: rules are enforced.' : 'Channel access saved: rules are off.';
}
