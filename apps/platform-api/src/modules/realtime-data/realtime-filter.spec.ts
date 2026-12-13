import { BadRequestException } from '@nestjs/common';
import { eventMatchesFilters, parseRowFilters } from './realtime-filter';
import type { DataChangeEvent } from './realtime-data.types';

/** #432: `filter=<column>=eq.<value>` narrows a stream on the server. */
const ev = (over: Partial<DataChangeEvent>): DataChangeEvent => ({
  eventId: 'e',
  type: 'INSERT',
  kind: 'table',
  entity: 't',
  new: null,
  old: null,
  commitTimestamp: 't',
  ...over,
});

describe('parseRowFilters', () => {
  it('reads eq, neq and in, repeated', () => {
    expect(parseRowFilters('user_id=eq.42')).toEqual([{ column: 'user_id', op: 'eq', values: ['42'] }]);
    expect(parseRowFilters(['status=neq.done', 'kind=in.(a, "b",c)'])).toEqual([
      { column: 'status', op: 'neq', values: ['done'] },
      { column: 'kind', op: 'in', values: ['a', 'b', 'c'] },
    ]);
    expect(parseRowFilters('note=eq.a=b.c')).toEqual([{ column: 'note', op: 'eq', values: ['a=b.c'] }]);
    expect(parseRowFilters(undefined)).toEqual([]);
    expect(parseRowFilters('')).toEqual([]);
  });

  it.each(['user_id', 'user_id=', 'user_id=eq', 'bad col=eq.1', 'x=like.%a', 'x=in.a,b', '=eq.1'])('refuses %s', (raw) => {
    expect(() => parseRowFilters(raw)).toThrow(BadRequestException);
  });

  it('refuses more than four filters', () => {
    expect(() => parseRowFilters(['a=eq.1', 'b=eq.1', 'c=eq.1', 'd=eq.1', 'e=eq.1'])).toThrow(/At most 4/);
  });
});

describe('eventMatchesFilters', () => {
  const f = parseRowFilters('user_id=eq.42');

  it('matches new on INSERT/UPDATE and old on DELETE, comparing as text', () => {
    expect(eventMatchesFilters(ev({ new: { user_id: 42 } }), f)).toBe(true);
    expect(eventMatchesFilters(ev({ type: 'UPDATE', new: { user_id: '7' } }), f)).toBe(false);
    expect(eventMatchesFilters(ev({ type: 'DELETE', old: { user_id: 42 } }), f)).toBe(true);
  });

  it('a row without the column does not match; no filters always matches', () => {
    expect(eventMatchesFilters(ev({ type: 'DELETE', old: { id: 1 } }), f)).toBe(false);
    expect(eventMatchesFilters(ev({ new: null }), f)).toBe(false);
    expect(eventMatchesFilters(ev({ new: { a: 1 } }), [])).toBe(true);
  });

  it('reads a collection document field from data', () => {
    expect(eventMatchesFilters(ev({ kind: 'collection', new: { id: 'x', data: { user_id: '42' } } }), f)).toBe(true);
  });

  it('neq excludes null; in matches any listed value; all filters must pass', () => {
    const neq = parseRowFilters('s=neq.done');
    expect(eventMatchesFilters(ev({ new: { s: null } }), neq)).toBe(false);
    expect(eventMatchesFilters(ev({ new: { s: 'open' } }), neq)).toBe(true);
    const both = parseRowFilters(['k=in.(a,b)', 'user_id=eq.42']);
    expect(eventMatchesFilters(ev({ new: { k: 'b', user_id: 42 } }), both)).toBe(true);
    expect(eventMatchesFilters(ev({ new: { k: 'c', user_id: 42 } }), both)).toBe(false);
  });
});
