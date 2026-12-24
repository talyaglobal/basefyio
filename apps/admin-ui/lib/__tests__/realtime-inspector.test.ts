import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import realtime from '../../messages/en/realtime.json';
import {
  INSPECTOR_MAX_EVENTS,
  connectionAfterError,
  describeRealtimeLimits,
  formatEventTime,
  initialInspectorState,
  inspectorReducer,
  parseInspectorFrame,
  payloadPreview,
  pushCapped,
  silentSource,
  type InspectorEvent,
} from '../realtime-inspector';
import type { RealtimeProjectStatus } from '../realtime-types';

const t = createTranslator({ locale: 'en', namespace: 'realtime.limits', messages: { realtime } });
const NOW = new Date('2026-12-08T10:00:00.000Z');

function ev(n: number): InspectorEvent {
  return { key: String(n), kind: 'data_change', time: NOW.toISOString(), target: 't', operation: 'INSERT', payload: { n } };
}

describe('parseInspectorFrame', () => {
  it('turns a data_change frame into a row', () => {
    const row = parseInspectorFrame(
      'data_change',
      JSON.stringify({
        eventId: 'e1',
        type: 'INSERT',
        kind: 'table',
        entity: 'orders',
        new: { id: 1, total: 5 },
        old: null,
        commitTimestamp: '2026-12-08T09:59:59.123Z',
      }),
      1,
      NOW,
    );
    expect(row).toEqual({
      key: '1-e1',
      kind: 'data_change',
      time: '2026-12-08T09:59:59.123Z',
      target: 'orders',
      operation: 'INSERT',
      payload: { id: 1, total: 5 },
    });
  });

  it('shows the old row for DELETE and both sides for UPDATE; marks collections', () => {
    const del = parseInspectorFrame(
      'data_change',
      JSON.stringify({ eventId: 'e2', type: 'DELETE', kind: 'collection', entity: 'posts', new: null, old: { id: 'a' } }),
      2,
      NOW,
    );
    expect(del?.payload).toEqual({ id: 'a' });
    expect(del).toMatchObject({ target: 'posts', collection: true });
    expect(del?.time).toBe(NOW.toISOString());

    const upd = parseInspectorFrame(
      'data_change',
      JSON.stringify({ eventId: 'e3', type: 'UPDATE', kind: 'table', entity: 'orders', new: { id: 1, total: 6 }, old: { id: 1 } }),
      3,
      NOW,
    );
    expect(upd?.payload).toEqual({ new: { id: 1, total: 6 }, old: { id: 1 } });
  });

  it('reads broadcast and presence frames', () => {
    const b = parseInspectorFrame(
      'broadcast',
      JSON.stringify({ eventId: 'b1', channel: 'broadcast:room-1', event: 'cursor', payload: { x: 1 }, sentAt: '2026-12-08T09:00:00Z' }),
      4,
      NOW,
    );
    expect(b).toMatchObject({ kind: 'broadcast', target: 'room-1', operation: 'cursor', payload: { x: 1 } });

    const p = parseInspectorFrame(
      'presence',
      JSON.stringify({ type: 'join', channel: 'broadcast:room-1', key: 'alice', at: '2026-12-08T09:00:01Z' }),
      5,
      NOW,
    );
    expect(p).toMatchObject({ kind: 'presence', target: 'room-1', operation: 'join', time: '2026-12-08T09:00:01Z' });
  });

  it('ignores control frames and malformed data', () => {
    expect(parseInspectorFrame('ready', '{"subscriptionId":"x"}', 1, NOW)).toBeNull();
    expect(parseInspectorFrame('ping', '{"ok":true}', 1, NOW)).toBeNull();
    expect(parseInspectorFrame('reconnect', '{"reason":"draining"}', 1, NOW)).toBeNull();
    expect(parseInspectorFrame('data_change', 'not json', 1, NOW)).toBeNull();
    expect(parseInspectorFrame('data_change', '[1,2]', 1, NOW)).toBeNull();
  });
});

describe('payloadPreview', () => {
  it('is single-line JSON cut with an ellipsis', () => {
    expect(payloadPreview({ a: 1 })).toBe('{"a":1}');
    expect(payloadPreview(null)).toBe('null');
    expect(payloadPreview(undefined)).toBe('');
    const long = payloadPreview({ s: 'x'.repeat(500) }, 20);
    expect(long).toHaveLength(20);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('inspector list', () => {
  it('keeps the newest first and never more than the cap', () => {
    let list: number[] = [];
    for (let i = 0; i < 150; i++) list = pushCapped(list, i);
    expect(list).toHaveLength(INSPECTOR_MAX_EVENTS);
    expect(list[0]).toBe(149);
    expect(list[INSPECTOR_MAX_EVENTS - 1]).toBe(50);
  });

  it('holds events while paused and shows them on resume', () => {
    let s = inspectorReducer(initialInspectorState, { type: 'event', event: ev(1) });
    s = inspectorReducer(s, { type: 'pause' });
    s = inspectorReducer(s, { type: 'event', event: ev(2) });
    s = inspectorReducer(s, { type: 'event', event: ev(3) });
    expect(s.events.map((e) => e.key)).toEqual(['1']);
    expect(s.pending.map((e) => e.key)).toEqual(['3', '2']);
    s = inspectorReducer(s, { type: 'resume' });
    expect(s.paused).toBe(false);
    expect(s.pending).toEqual([]);
    expect(s.events.map((e) => e.key)).toEqual(['3', '2', '1']);
  });

  it('caps the merged list on resume and clears both lists', () => {
    let s = inspectorReducer(initialInspectorState, { type: 'event', event: ev(1) }, 3);
    s = inspectorReducer(s, { type: 'event', event: ev(2) }, 3);
    s = inspectorReducer(s, { type: 'pause' }, 3);
    s = inspectorReducer(s, { type: 'event', event: ev(3) }, 3);
    s = inspectorReducer(s, { type: 'event', event: ev(4) }, 3);
    s = inspectorReducer(s, { type: 'resume' }, 3);
    expect(s.events.map((e) => e.key)).toEqual(['4', '3', '2']);
    s = inspectorReducer(s, { type: 'pause' }, 3);
    s = inspectorReducer(s, { type: 'event', event: ev(5) }, 3);
    s = inspectorReducer(s, { type: 'clear' }, 3);
    expect(s.events).toEqual([]);
    expect(s.pending).toEqual([]);
    expect(s.paused).toBe(true);
  });
});

describe('connectionAfterError', () => {
  it('treats 4xx as final and everything else as a reconnect', () => {
    expect(connectionAfterError(403).state).toBe('error');
    expect(connectionAfterError(400)).toEqual({ state: 'error', message: 'refused', status: 400 });
    expect(connectionAfterError(502).state).toBe('reconnecting');
    expect(connectionAfterError(undefined).state).toBe('reconnecting');
  });
});

describe('formatEventTime', () => {
  it('formats a timestamp and keeps an unparseable one', () => {
    expect(formatEventTime('2026-12-08T09:59:59.123Z')).toMatch(/^\d{2}:\d{2}:59\.123$/);
    expect(formatEventTime('nope')).toBe('nope');
  });
});

describe('describeRealtimeLimits', () => {
  const status: RealtimeProjectStatus = {
    connectionsOnThisServer: 2,
    rlsFilter: 'all',
    heartbeatSeconds: 25,
    replay: { windowSeconds: 120, maxEvents: 500 },
    presence: { ttlSeconds: 90, keyMaxLength: 128, metaMaxBytes: 1024 },
    broadcast: { maxBytes: 65536, ratePerMin: 600, projectRatePerMin: 6000, requireJwt: false },
    sources: { events: ['REST API'], silent: ['SQL editor'] },
  };

  it('lists only what the server returned, formatted', () => {
    const rows = Object.fromEntries(describeRealtimeLimits(status, t).map((r) => [r.label, r.value]));
    expect(rows).toEqual({
      'Open streams (this server)': '2',
      'Row-level security filter': 'Every subscriber',
      'Resume after reconnect': '2 min, up to 500 events',
      Heartbeat: 'every 25 s',
      'Presence expiry': '90 s',
      'Broadcast payload': 'up to 64 KB',
      'Broadcast rate': '600/min per sender, 6,000/min per project',
    });
  });

  it('omits broadcast rows when the server has no broadcast, and says Off / Disabled', () => {
    const noBroadcast = describeRealtimeLimits({ ...status, broadcast: null, replay: { windowSeconds: 0, maxEvents: 500 } }, t);
    expect(noBroadcast.some((r) => r.label.startsWith('Broadcast'))).toBe(false);
    expect(noBroadcast.find((r) => r.label === 'Resume after reconnect')?.value).toBe('Off');

    const disabled = describeRealtimeLimits({ ...status, broadcast: { ...status.broadcast!, projectRatePerMin: 0 } }, t);
    expect(disabled.find((r) => r.label === 'Broadcast rate')?.value).toBe('Disabled');
  });
});

describe('silentSource', () => {
  it('has a word for every phrase the API sends', () => {
    const api = readFileSync(join(__dirname, '../../../platform-api/src/modules/realtime-data/realtime-data.controller.ts'), 'utf8');
    const phrases = [.../silent: \[(.*)\]/.exec(api)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(phrases.length).toBeGreaterThan(0);
    const keys = createTranslator({ locale: 'en', namespace: 'realtime.limits', messages: { realtime }, getMessageFallback: () => '', onError: () => {} });
    const marked = Object.assign((key: string) => `<${keys(key as never)}>`, keys) as unknown as typeof t;
    for (const phrase of phrases) expect(silentSource(phrase, marked)).toMatch(/^<.+>$/);
    expect(silentSource('a source of a later version', marked)).toBe('a source of a later version');
  });
});
