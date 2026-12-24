import { readFileSync } from 'fs';
import { join } from 'path';
import { IntlMessageFormat } from 'intl-messageformat';
import { notificationText } from '../../../admin-ui/lib/i18n/notification-text';
import { NOTIFICATION_KINDS, bellMessage, purgeWarningMessage } from '../modules/notifications/bell-message';
import { changeParams, describeChange, type FeedbackChange } from '../modules/feedback/feedback-notify';

/**
 * Both sides of a bell notification: what the API stores as kind + params, written by the dashboard from its English
 * catalog, is the English text the API stores beside it. A kind added to one side only fails here.
 */
const catalog = JSON.parse(readFileSync(join(__dirname, '../../../admin-ui/messages/en/notifications.json'), 'utf8'));
const t = (key: string, values?: Record<string, string | number>) => {
  const message = key.split('.').reduce((o: any, k) => o?.[k], catalog);
  return typeof message === 'string' ? String(new IntlMessageFormat(message, 'en').format(values)) : `notifications.${key}`;
};
const list = (items: string[]) => new Intl.ListFormat('en', { type: 'unit' }).format(items);

const event = (entityType: string, action: string, payload: Record<string, unknown>) =>
  bellMessage({ entityType, action, entityId: 'e1', payload } as any)!;
const reporter = (change: FeedbackChange) =>
  event('feedback', 'reporter_notified', {
    title: 'Button',
    summary: describeChange(change).join(' '),
    change: changeParams(change),
    actorName: change.actorName,
  });

const rows = [
  event('feedback', 'created', { title: 'Button', actorName: 'Ada', actorEmail: 'ada@example.com' }),
  event('feedback', 'created', { title: 'Button', actorName: 'Ada', actorEmail: null }),
  ...['OPEN', 'IN_PROGRESS', 'AWAITING_REPLY', 'DONE', 'CLOSED'].map((to) =>
    event('feedback', 'status_changed', { title: 'Button', from: 'OPEN', to, actorName: 'Ada' }),
  ),
  event('feedback', 'updated', { title: 'Button', actorName: 'Ada' }),
  reporter({ actorName: 'Ada', comments: ['Fixed'], status: { from: 'OPEN', to: 'AWAITING_REPLY' }, edited: true }),
  reporter({ actorName: 'Ada', status: { from: 'IN_PROGRESS', to: 'DONE' } }),
  reporter({ actorName: 'Ada', comments: ['Hi'], status: { from: 'OPEN', to: 'OPEN' } }),
  reporter({ actorName: 'basefyio', autoClosed: true }),
  event('feedback', 'deleted', { title: 'Button', actorName: null }),
  event('feedback_comment', 'comment_added', { feedbackId: 'f1', feedbackTitle: 'Button', actorName: 'Ada', commentPreview: 'It {works} <b>' }),
  event('feedback_comment', 'comment_added', { feedbackId: 'f1', feedbackTitle: 'Button', actorName: 'Ada' }),
  event('job_application', 'created', { postingTitle: 'Engineer', reference: 'APP-1' }),
  event('job_application', 'created', { postingTitle: 'Engineer' }),
  event('project', 'created', { name: 'Shop', actorName: 'Ada' }),
  event('project', 'updated', { name: 'Shop', actorName: 'Ada', changes: ['name', 'description', 'folder', 'tags'] }),
  event('project', 'updated', { name: 'Shop', actorName: 'Ada', status: 'PAUSED' }),
  // What a finished branch copy publishes: no name of either.
  event('project', 'updated', { branchSyncStatus: 'ready', parentProjectId: 'p0' }),
  event('project', 'updated', { name: 'Shop', status: 'ACTIVE', byRequest: true, wasDeactivated: true, used: 2, max: 3 }),
  event('project', 'updated', { name: 'Shop', status: 'ACTIVE', byRequest: true, wasDeactivated: true }),
  event('project', 'deleted', { name: 'Shop', actorName: 'Ada' }),
  event('project', 'restored', { name: 'Shop', actorName: 'Ada' }),
  purgeWarningMessage('Shop', 5),
  purgeWarningMessage('Shop', 1),
];

describe('bell notifications: the API and the dashboard', () => {
  it.each(rows.map((r) => [r.kind, r.message, r] as const))('%s: %s', (_kind, message, row) => {
    // Other stored text, so that falling back to it cannot pass.
    const stored = { title: 'stored', message: 'stored', kind: row.kind, params: JSON.parse(JSON.stringify(row.params)) };
    expect(notificationText(stored, { t, list })).toEqual({ title: row.title, message });
  });

  it('covers every kind the API can store', () => {
    expect([...new Set(rows.map((r) => r.kind))].sort()).toEqual([...NOTIFICATION_KINDS].sort());
  });
});
