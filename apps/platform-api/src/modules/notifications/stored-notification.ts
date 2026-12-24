import { RealtimeEventEnvelope } from '../../common/realtime/realtime-events.types';
import { describeChange } from '../feedback/feedback-notify';
import { bellMessage, NotificationKind, NotificationParams, purgeWarningMessage } from './bell-message';

type Event = Pick<RealtimeEventEnvelope, 'entityType' | 'action'> & { payload: Record<string, unknown> };
/** The text a row was written with, taken apart again into the event behind it. */
type Read = (message: string) => Event | null;

const STATUS = 'open|in progress|awaiting reply|done|closed';
const code = (status: string) => status.toUpperCase().replace(' ', '_');
const event = (entityType: string, action: string, payload: Record<string, unknown>) => ({ entityType, action, payload }) as Event;

const actorAnd = (entityType: string, action: string, name: 'title' | 'name', pattern: RegExp): Read => (message) => {
  const m = pattern.exec(message);
  return m && event(entityType, action, { actorName: m[1], [name]: m[2] });
};

/** By the title of the row: each kind has its own. */
const READ: Readonly<Record<string, Read>> = {
  'New feedback submitted': (message) => {
    const m = /^(.+?)(?: \(([^()\s]+@[^()\s]+)\))? submitted "(.*)"\.$/s.exec(message);
    return m && event('feedback', 'created', { actorName: m[1], actorEmail: m[2], title: m[3] });
  },
  'Feedback status updated': (message) => {
    const m = new RegExp(`^(.+?) marked "(.*)" as (${STATUS})\\.$`, 's').exec(message);
    return m && event('feedback', 'status_changed', { actorName: m[1], title: m[2], to: code(m[3]) });
  },
  'Feedback updated': actorAnd('feedback', 'updated', 'title', /^(.+?) updated "(.*)"\.$/s),
  'Feedback deleted': actorAnd('feedback', 'deleted', 'title', /^(.+?) deleted "(.*)"\.$/s),
  'Update on your feedback': (message) => {
    const m = new RegExp(
      `^"(.*)": (This item was closed automatically .+? Reply to reopen it\\.)? ?(?:(\\S.*?) commented\\.)? ?` +
        `(?:Status changed from (${STATUS}) to (${STATUS})\\.)? ?(?:We need your reply to go on\\.)? ?(?:(\\S.*?) edited the title or description\\.)?$`,
      's',
    ).exec(message);
    if (!m) return null;
    const change = { autoClosed: !!m[2], commented: !!m[3], ...(m[4] ? { from: code(m[4]), to: code(m[5]) } : {}), edited: !!m[6] };
    const actorName = m[3] ?? m[6];
    const summary = describeChange({
      actorName: actorName ?? '',
      autoClosed: change.autoClosed,
      comments: change.commented ? [''] : [],
      status: m[4] ? { from: code(m[4]), to: code(m[5]) } : undefined,
      edited: change.edited,
    } as unknown as Parameters<typeof describeChange>[0]).join(' ');
    return event('feedback', 'reporter_notified', { actorName, title: m[1], change, summary });
  },
  'New feedback comment': (message) => {
    const plain = /^(.+?) commented on "(.*)"\.$/s.exec(message);
    if (plain) return event('feedback_comment', 'comment_added', { actorName: plain[1], feedbackTitle: plain[2] });
    const m = /^(.+?) on "(.*?)": (.+)$/s.exec(message);
    return m && event('feedback_comment', 'comment_added', { actorName: m[1], feedbackTitle: m[2], commentPreview: m[3] });
  },
  'New job application': (message) => {
    const m = /^A new application for "(.*)" arrived(?: \(([^()]+)\))?\.$/s.exec(message);
    return m && event('job_application', 'created', { postingTitle: m[1], reference: m[2] });
  },
  'New project created': actorAnd('project', 'created', 'name', /^(.+?) created "(.*)"\.$/s),
  'Project updated': (message) => {
    const m = /^(.+?) updated "(.*?)"(?: \(([a-z, ]+)\))?\.$/s.exec(message);
    return m && event('project', 'updated', { actorName: m[1], name: m[2], changes: m[3]?.split(', ') });
  },
  'Project deleted': actorAnd('project', 'deleted', 'name', /^(.+?) moved "(.*)" to trash\.$/s),
  'Project restored': actorAnd('project', 'restored', 'name', /^(.+?) restored "(.*)"\.$/s),
};

/** The words bellMessage() writes for what the event did not name. They are left out, so the dashboard uses its own. */
const UNNAMED: Readonly<Record<string, string[]>> = {
  actor: ['Someone'],
  title: ['a feedback', 'a new feedback', 'your feedback'],
  name: ['a project'],
  role: ['a role'],
};

/**
 * Kind and params of a row stored before v5.24.0, which has only its English text. Null unless the same text comes out
 * again when it is written from what was read: a sentence that is not surely ours is shown as it is stored.
 */
export function readStoredNotification(row: { title: string; message: string }): { kind: NotificationKind; params: NotificationParams } | null {
  const purge = /^"(.*)" will be deleted permanently in about (\d{1,4}) hours?\. Restore it from the trash to keep it\.$/s.exec(row.message);
  const read = Object.prototype.hasOwnProperty.call(READ, row.title) ? READ[row.title](row.message) : null;
  const again = purge
    ? purgeWarningMessage(purge[1], Number(purge[2]))
    : read && bellMessage({ ...read, entityId: '' } as unknown as RealtimeEventEnvelope);
  if (!again?.kind || !again.params || again.title !== row.title || again.message !== row.message) return null;
  const known = Object.entries(again.params).filter(([key, value]) => !UNNAMED[key]?.includes(value as string));
  return { kind: again.kind, params: Object.fromEntries(known) };
}
