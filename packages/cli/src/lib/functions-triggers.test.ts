import { describe, expect, it } from 'vitest';
import { PackError } from './functions';
import { buildTriggerBody, parseEventsArg, parseMaxAttemptsArg, parseSourceArg, parseStatusArg, parseTableArg, triggerTarget } from './functions-triggers';

describe('trigger arguments', () => {
  it('reads sources and their short names', () => {
    expect(parseSourceArg('db')).toBe('database');
    expect(parseSourceArg('Storage')).toBe('storage');
    expect(parseSourceArg('auth')).toBe('auth');
    expect(() => parseSourceArg('cron')).toThrow(PackError);
  });

  it('reads events per source, expanding short forms', () => {
    expect(parseEventsArg('database', 'insert, update')).toEqual(['insert', 'update']);
    expect(parseEventsArg('storage', 'created')).toEqual(['object.created']);
    expect(parseEventsArg('auth', 'created,signed-in,user.deleted')).toEqual(['user.created', 'user.signed_in', 'user.deleted']);
    expect(parseEventsArg('database', undefined)).toBeUndefined();
    expect(() => parseEventsArg('database', 'truncate')).toThrow(/insert, update, delete/);
    expect(() => parseEventsArg('storage', 'insert')).toThrow(PackError);
    expect(() => parseEventsArg('auth', ' , ')).toThrow(PackError);
  });

  it('reads a table with or without its schema and refuses anything else', () => {
    expect(parseTableArg('orders')).toEqual({ schema: 'public', table: 'orders' });
    expect(parseTableArg('sales.orders')).toEqual({ schema: 'sales', table: 'orders' });
    for (const bad of [undefined, '', 'a.b.c', 'orders;drop', '"x"', '1abc']) expect(() => parseTableArg(bad)).toThrow(PackError);
  });

  it('checks max attempts and status', () => {
    expect(parseMaxAttemptsArg('3')).toBe(3);
    expect(parseMaxAttemptsArg(undefined)).toBeUndefined();
    for (const bad of ['0', '11', '2.5', 'x']) expect(() => parseMaxAttemptsArg(bad)).toThrow(PackError);
    expect(parseStatusArg('DEAD')).toBe('dead');
    expect(() => parseStatusArg('lost')).toThrow(PackError);
  });

  it('builds the create body', () => {
    expect(buildTriggerBody('database', 'orders', { events: 'insert', maxAttempts: '3' })).toEqual({
      source: 'database',
      schema: 'public',
      table: 'orders',
      events: ['insert'],
      maxAttempts: 3,
    });
    expect(buildTriggerBody('storage', 'avatars', { disabled: true })).toEqual({ source: 'storage', bucket: 'avatars', enabled: false });
    expect(buildTriggerBody('storage', undefined, {})).toEqual({ source: 'storage' });
    expect(buildTriggerBody('auth', undefined, { events: 'created' })).toEqual({ source: 'auth', events: ['user.created'] });
    expect(() => buildTriggerBody('auth', 'x', {})).toThrow(/no target/);
    expect(() => buildTriggerBody('storage', 'Bad Bucket', {})).toThrow(PackError);
    expect(() => buildTriggerBody('database', undefined, {})).toThrow(/needs a table/);
  });

  it('describes what a trigger watches', () => {
    expect(triggerTarget({ source: 'database', schema: 'public', table: 'orders', bucket: null })).toBe('public.orders');
    expect(triggerTarget({ source: 'storage', schema: null, table: null, bucket: null })).toBe('every bucket');
    expect(triggerTarget({ source: 'storage', schema: null, table: null, bucket: 'a' })).toBe('bucket a');
    expect(triggerTarget({ source: 'auth', schema: null, table: null, bucket: null })).toBe('users');
  });
});
