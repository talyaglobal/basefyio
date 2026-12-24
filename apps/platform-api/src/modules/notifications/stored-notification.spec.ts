import { RealtimeEventEnvelope } from '../../common/realtime/realtime-events.types';
import { FeedbackStatus } from '@prisma/client';
import { changeParams, describeChange } from '../feedback/feedback-notify';
import { bellMessage, NOTIFICATION_KINDS, purgeWarningMessage } from './bell-message';
import { NotificationsService } from './notifications.service';
import { readStoredNotification } from './stored-notification';

const bell = (entityType: string, action: string, payload: Record<string, unknown>) =>
  bellMessage({ entityType, action, entityId: 'e1', payload } as unknown as RealtimeEventEnvelope)!;
const notified = (change: Record<string, unknown>) => {
  const c = { actorName: 'Ada', ...change } as unknown as Parameters<typeof describeChange>[0];
  return bell('feedback', 'reporter_notified', { actorName: 'Ada', title: 'Say "hi": twice', change: changeParams(c), summary: describeChange(c).join(' ') });
};
const status = (from: FeedbackStatus, to: FeedbackStatus) => ({ status: { from, to } });

const ROWS = [
  bell('feedback', 'created', { actorName: 'Ada L.', actorEmail: 'ada@example.com', title: 'Dark "mode"' }),
  bell('feedback', 'created', { actorName: 'Ada', title: 'Two\nlines' }),
  bell('feedback', 'status_changed', { actorName: 'Ada', title: 'Export', to: 'IN_PROGRESS' }),
  bell('feedback', 'status_changed', { actorName: 'Ada', title: 'Export', to: 'AWAITING_REPLY' }),
  bell('feedback', 'updated', { actorName: 'Ada', title: 'Export' }),
  bell('feedback', 'deleted', { actorName: 'Ada', title: 'Export' }),
  bell('feedback_comment', 'comment_added', { actorName: 'Ada', feedbackTitle: 'Export', commentPreview: 'It "works": now' }),
  bell('feedback_comment', 'comment_added', { actorName: 'Ada', feedbackTitle: 'Export' }),
  bell('job_application', 'created', { postingTitle: 'Engineer (remote)', reference: 'BF-12' }),
  bell('project', 'created', { actorName: 'Ada', name: 'shop' }),
  bell('project', 'updated', { actorName: 'Ada', name: 'shop', changes: ['name', 'tags'] }),
  bell('project', 'updated', { actorName: 'Ada', name: 'shop (old)' }),
  bell('project', 'deleted', { actorName: 'Ada', name: 'shop' }),
  bell('project', 'restored', { actorName: 'Ada', name: 'shop' }),
  purgeWarningMessage('shop', 6),
  purgeWarningMessage('a "b" c', 1),
  notified({ comments: ['x'] }),
  notified({ comments: ['x'], ...status('OPEN', 'IN_PROGRESS') }),
  notified({ ...status('IN_PROGRESS', 'AWAITING_REPLY'), edited: true }),
  notified({ edited: true }),
];
/** The dashboard never needs what was false or missing. */
const said = (params: object) => Object.fromEntries(Object.entries(params).filter(([, v]) => v !== false));

describe('readStoredNotification', () => {
  it.each(ROWS.map((r) => [r.message, r] as const))('reads back: %s', (_, row) => {
    const read = readStoredNotification({ title: row.title, message: row.message })!;
    expect({ kind: read?.kind, params: said(read?.params ?? {}) }).toEqual({ kind: row.kind, params: said(row.params!) });
  });

  it('covers every kind', () => {
    // Newer than the kind column: every row of it was stored with its kind.
    const later = ['PROJECT_OPENED_BY_REQUEST'];
    expect(new Set(ROWS.map((r) => r.kind))).toEqual(new Set(NOTIFICATION_KINDS.filter((k) => !later.includes(k))));
  });

  it('leaves out the words that stand for a missing name', () => {
    const row = bell('project', 'created', {});
    expect(readStoredNotification(row)).toEqual({ kind: 'PROJECT_CREATED', params: {} });
  });

  it.each([
    ['Project updated', 'Ada renamed "shop".'],
    ['Something else', 'Ada created "shop".'],
    ['Project in the trash will be deleted', '"shop" will be deleted soon.'],
    ['constructor', 'x'],
  ])('leaves a text it does not know alone: %s', (title, message) => {
    expect(readStoredNotification({ title, message })).toBeNull();
  });

  it('fills in the list, and never touches a row that has a kind', async () => {
    const old = { id: '1', ...purgeWarningMessage('shop', 6), kind: null, params: null };
    const unknown = { id: '2', title: 'T', message: 'M', kind: null, params: null };
    const fresh = { id: '3', ...purgeWarningMessage('shop', 6), kind: 'KEPT', params: { a: 1 } };
    const prisma = { notification: { findMany: jest.fn().mockResolvedValue([old, unknown, fresh]), count: jest.fn().mockResolvedValue(0) } };
    const { items } = await new NotificationsService(prisma as never).list('u1');
    expect(items[0]).toMatchObject({ id: '1', kind: 'PROJECT_PURGE_WARNING', params: { name: 'shop', hours: 6 } });
    expect(items[1]).toEqual(unknown);
    expect(items[2]).toBe(fresh);
  });
});
