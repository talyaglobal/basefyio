import type { ChannelAccess, ChannelAction, ChannelActor, ChannelRule } from './realtime-types';

/** Mirrors apps/platform-api/src/modules/realtime-data/realtime-channel-access.ts; the server decides. */
export const CHANNEL_ACTORS: ChannelActor[] = ['service', 'authenticated', 'anon'];
export const CHANNEL_ACTIONS: ChannelAction[] = ['join', 'send', 'presence'];

/** `table:public.x` → `table:x`, `collection:nosql.x` → `collection:x` (the server does the same). */
export function normalizeChannelPattern(pattern: string): string {
  if (pattern.startsWith('table:public.')) return `table:${pattern.slice('table:public.'.length)}`;
  if (pattern.startsWith('collection:nosql.')) return `collection:${pattern.slice('collection:nosql.'.length)}`;
  return pattern;
}

/** Why a pattern is refused: `key` is a message of `realtime.access.problem`, `values` its arguments. */
export type PatternProblem =
  | { key: 'empty' | 'characters' | 'double' | 'start'; values?: undefined }
  | { key: 'tooLong' | 'wildcards'; values: { max: string } }
  | { key: 'schema'; values: { kind: string } };

/** Why a pattern would be refused (null = fine); the server checks again. */
export function channelPatternProblem(raw: string, maxLength = 140, maxWildcards = 3): PatternProblem | null {
  const pattern = normalizeChannelPattern(raw);
  if (!pattern) return { key: 'empty' };
  if (pattern.length > maxLength) return { key: 'tooLong', values: { max: String(maxLength) } };
  if (!/^[A-Za-z0-9_.:*-]+$/.test(pattern)) return { key: 'characters' };
  if (pattern.split('*').length - 1 > maxWildcards) return { key: 'wildcards', values: { max: String(maxWildcards) } };
  if (pattern.includes('**')) return { key: 'double' };
  if (pattern === '*') return null;
  const i = pattern.indexOf(':');
  const kind = i > 0 ? pattern.slice(0, i) : '';
  if (!['broadcast', 'table', 'collection'].includes(kind) || pattern.length === i + 1) return { key: 'start' };
  if (kind !== 'broadcast' && !/^[A-Za-z0-9_*]+$/.test(pattern.slice(i + 1))) return { key: 'schema', values: { kind } };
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
