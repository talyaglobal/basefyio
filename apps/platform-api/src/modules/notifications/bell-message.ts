import { RealtimeEventEnvelope } from '../../common/realtime/realtime-events.types';

/**
 * Every notification the API stores. The dashboard has a text for each in its `notifications` catalog and shows the
 * stored English one for a kind it does not know, so a kind is never renamed. src/docs/admin-ui-notifications.spec.ts
 * checks both sides.
 */
export const NOTIFICATION_KINDS = [
  'FEEDBACK_CREATED',
  'FEEDBACK_STATUS_CHANGED',
  'FEEDBACK_UPDATED',
  'FEEDBACK_REPORTER_NOTIFIED',
  'FEEDBACK_DELETED',
  'FEEDBACK_COMMENT_ADDED',
  'JOB_APPLICATION_CREATED',
  'PROJECT_CREATED',
  'PROJECT_UPDATED',
  'PROJECT_OPENED_BY_REQUEST',
  'PROJECT_DELETED',
  'PROJECT_RESTORED',
  'PROJECT_PURGE_WARNING',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Names, codes and numbers of a notification, never a sentence. What is not known is left out. */
export type NotificationParams = Record<string, string | number | boolean | string[]>;

/** A preview may end in half an emoji. The database refuses the whole row for it, in a text column too. */
const HALF_CHARACTER = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Leaves out what is empty. */
function params(values: Record<string, unknown>): NotificationParams {
  const out: NotificationParams = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string') {
      const text = value.replace(HALF_CHARACTER, '');
      if (text) out[key] = text;
    } else if (typeof value === 'number' || value === true) out[key] = value;
    else if (Array.isArray(value) && value.length) out[key] = value.map(String);
  }
  return out;
}

export interface BellMessage {
  /** `job_application`: a new careers application (ROOT only). */
  type: 'feedback' | 'job_application';
  title: string;
  message: string;
  href: string;
  /** Both are missing only when the event does not carry the data behind its text. */
  kind?: NotificationKind;
  params?: NotificationParams;
}

/** The bell text for a realtime event, or null when the event is not a bell notification. */
export function bellMessage(e: RealtimeEventEnvelope): BellMessage | null {
  const p = e.payload ?? {};
  const str = (k: string, fallback: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : fallback);
  const actor = str('actorName', 'Someone');
  const fb = `/dashboard/feedbacks#feedback-${e.entityId}`;
  const make = (kind: NotificationKind, values: Record<string, unknown>, title: string, message: string, href: string): BellMessage => ({
    type: 'feedback',
    title,
    message,
    href,
    kind,
    params: params({ actor: p.actorName, ...values }),
  });

  if (e.entityType === 'feedback') {
    const title = str('title', 'a feedback');
    switch (e.action) {
      case 'created': {
        const email = typeof p.actorEmail === 'string' ? ` (${p.actorEmail})` : '';
        return make('FEEDBACK_CREATED', { title: p.title, actorEmail: p.actorEmail }, 'New feedback submitted', `${actor}${email} submitted "${str('title', 'a new feedback')}".`, fb);
      }
      case 'status_changed': {
        const to = typeof p.to === 'string' ? p.to.replace('_', ' ').toLowerCase() : 'updated';
        return make('FEEDBACK_STATUS_CHANGED', { title: p.title, status: p.to }, 'Feedback status updated', `${actor} marked "${title}" as ${to}.`, fb);
      }
      case 'updated':
        return make('FEEDBACK_UPDATED', { title: p.title }, 'Feedback updated', `${actor} updated "${title}".`, fb);
      case 'reporter_notified': {
        const change = p.change && typeof p.change === 'object' ? (p.change as Record<string, unknown>) : null;
        const text = make(
          'FEEDBACK_REPORTER_NOTIFIED',
          { ...change, title: p.title },
          'Update on your feedback',
          `"${str('title', 'your feedback')}": ${str('summary', 'It was updated.')}`,
          fb,
        );
        return change ? text : { ...text, kind: undefined, params: undefined };
      }
      case 'deleted':
        return make('FEEDBACK_DELETED', { title: p.title }, 'Feedback deleted', `${actor} deleted "${title}".`, '/dashboard/feedbacks');
    }
  }
  if (e.entityType === 'feedback_comment' && e.action === 'comment_added') {
    const title = str('feedbackTitle', 'a feedback');
    const preview = typeof p.commentPreview === 'string' ? p.commentPreview.replace(HALF_CHARACTER, '') : null;
    return make(
      'FEEDBACK_COMMENT_ADDED',
      { title: p.feedbackTitle, comment: p.commentPreview },
      'New feedback comment',
      preview ? `${actor} on "${title}": ${preview}` : `${actor} commented on "${title}".`,
      p.feedbackId ? `/dashboard/feedbacks#feedback-${String(p.feedbackId)}` : '/dashboard/feedbacks',
    );
  }
  if (e.entityType === 'job_application' && e.action === 'created') {
    // Never the applicant's name or address: this row outlives an erasure of the application.
    const role = str('postingTitle', 'a role');
    const ref = typeof p.reference === 'string' && p.reference ? ` (${p.reference})` : '';
    return {
      type: 'job_application',
      title: 'New job application',
      message: `A new application for "${role}" arrived${ref}.`,
      href: `/console/careers?application=${encodeURIComponent(e.entityId)}`,
      kind: 'JOB_APPLICATION_CREATED',
      params: params({ role: p.postingTitle, reference: p.reference }),
    };
  }
  if (e.entityType === 'project') {
    const name = str('name', 'a project');
    const page = `/dashboard/projects/${e.entityId}`;
    switch (e.action) {
      case 'created':
        return make('PROJECT_CREATED', { name: p.name }, 'New project created', `${actor} created "${name}".`, page);
      case 'updated': {
        // Nobody did it: a request opened the project (ProjectWakeService). The bell tells the members only
        // when it had been deactivated, because it takes its place in the plan again.
        if (p.byRequest === true) {
          if (p.wasDeactivated !== true) return null;
          const slots = typeof p.used === 'number' && typeof p.max === 'number' ? { used: p.used, max: p.max } : null;
          return {
            type: 'feedback',
            title: 'Project activated by a request',
            message: slots
              ? `"${name}" was deactivated. A request reached it, so it is active again and counts toward the project limit: ${slots.used} of ${slots.max} projects.`
              : `"${name}" was deactivated. A request reached it, so it is active again.`,
            href: page,
            kind: 'PROJECT_OPENED_BY_REQUEST',
            params: params({ name: p.name, ...slots }),
          };
        }
        const changes = Array.isArray(p.changes) ? (p.changes as string[]).join(', ') : null;
        return make(
          'PROJECT_UPDATED',
          { name: p.name, changes: p.changes },
          'Project updated',
          changes ? `${actor} updated "${name}" (${changes}).` : `${actor} updated "${name}".`,
          page,
        );
      }
      case 'deleted':
        return make('PROJECT_DELETED', { name: p.name }, 'Project deleted', `${actor} moved "${name}" to trash.`, '/dashboard/projects');
      case 'restored':
        return make('PROJECT_RESTORED', { name: p.name }, 'Project restored', `${actor} restored "${name}".`, page);
    }
  }
  return null;
}

/** The warning before a project in the trash is deleted for good (ProjectTrashNoticeService). */
export function purgeWarningMessage(name: string, hours: number) {
  return {
    type: 'project.purge_warning',
    title: 'Project in the trash will be deleted',
    message: `"${name}" will be deleted permanently in about ${hours} ${hours === 1 ? 'hour' : 'hours'}. Restore it from the trash to keep it.`,
    href: '/dashboard/projects?view=trash',
    kind: 'PROJECT_PURGE_WARNING' as const satisfies NotificationKind,
    params: params({ name, hours }),
  };
}
