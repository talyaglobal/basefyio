/** What a stored notification brings (`GET /notifications`): the English text, and since `kind` and `params` exist the data behind it. */
export interface StoredNotification {
  title: string;
  message: string;
  kind?: string | null;
  params?: Record<string, unknown> | null;
}

type Values = Record<string, string | number>;
/** Structural, not next-intl's: apps/platform-api/src/docs/admin-ui-notifications.spec.ts compiles this file too. */
export interface NotificationWriter {
  /** `useTranslations('notifications')`. */
  t: (key: string, values?: Values) => string;
  /** "a, b, c" in the reader's language. */
  list: (items: string[]) => string;
}

/** Writes the message of one kind; null when the params do not say enough for it. */
type Write = (p: Record<string, unknown>, t: (key: string, values?: Values) => string, list: NotificationWriter['list']) => string | null;

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const PROJECT_FIELDS = ['name', 'description', 'folder', 'tags'];

const actorAnd = (kind: string, param: 'title' | 'name', unnamed: string): Write => (p, t) =>
  t(`${kind}.message`, { actor: text(p.actor) ?? t('someone'), [param]: text(p[param]) ?? t(unnamed) });
const feedback = (kind: string) => actorAnd(kind, 'title', 'unnamedFeedback');
const project = (kind: string) => actorAnd(kind, 'name', 'unnamedProject');

/** One entry for each of NOTIFICATION_KINDS in the API (modules/notifications/bell-message.ts). */
const WRITE: Readonly<Record<string, Write>> = {
  FEEDBACK_CREATED: (p, t) => {
    const values = { actor: text(p.actor) ?? t('someone'), title: text(p.title) ?? t('unnamedFeedback') };
    const email = text(p.actorEmail);
    return email ? t('FEEDBACK_CREATED.messageWithEmail', { ...values, email }) : t('FEEDBACK_CREATED.message', values);
  },
  FEEDBACK_STATUS_CHANGED: (p, t) =>
    t('FEEDBACK_STATUS_CHANGED.message', {
      actor: text(p.actor) ?? t('someone'),
      title: text(p.title) ?? t('unnamedFeedback'),
      status: text(p.status) ?? 'other',
    }),
  FEEDBACK_UPDATED: feedback('FEEDBACK_UPDATED'),
  FEEDBACK_REPORTER_NOTIFIED: (p, t) => {
    const actor = text(p.actor) ?? t('someone');
    const [from, to] = [text(p.from), text(p.to)];
    const part = (name: string, values?: Values) => t(`FEEDBACK_REPORTER_NOTIFIED.${name}`, values);
    // The order of describeChange() in the API, which writes the same sentences in the mail.
    const changes = [
      p.autoClosed === true && part('autoClosed'),
      p.commented === true && part('commented', { actor }),
      from && to && part('statusChanged', { from, to }),
      to === 'AWAITING_REPLY' && part('replyNeeded'),
      p.edited === true && part('edited', { actor }),
    ].filter(Boolean);
    return changes.length ? part('message', { title: text(p.title) ?? t('unnamedFeedback'), changes: changes.join(' ') }) : null;
  },
  FEEDBACK_DELETED: feedback('FEEDBACK_DELETED'),
  FEEDBACK_COMMENT_ADDED: (p, t) => {
    const values = { actor: text(p.actor) ?? t('someone'), title: text(p.title) ?? t('unnamedFeedback') };
    const comment = text(p.comment);
    return comment ? t('FEEDBACK_COMMENT_ADDED.messageWithComment', { ...values, comment }) : t('FEEDBACK_COMMENT_ADDED.message', values);
  },
  JOB_APPLICATION_CREATED: (p, t) => {
    const role = text(p.role) ?? t('unnamedRole');
    const reference = text(p.reference);
    return reference ? t('JOB_APPLICATION_CREATED.messageWithReference', { role, reference }) : t('JOB_APPLICATION_CREATED.message', { role });
  },
  PROJECT_CREATED: project('PROJECT_CREATED'),
  PROJECT_UPDATED: (p, t, list) => {
    if (!Array.isArray(p.changes) || !p.changes.length) return project('PROJECT_UPDATED')(p, t, list);
    // A field this version has no word for: the stored text names it.
    if (!p.changes.every((field) => PROJECT_FIELDS.includes(field))) return null;
    return t('PROJECT_UPDATED.messageWithChanges', {
      actor: text(p.actor) ?? t('someone'),
      name: text(p.name) ?? t('unnamedProject'),
      changes: list(p.changes.map((field) => t(`projectField.${field}`))),
    });
  },
  PROJECT_OPENED_BY_REQUEST: (p, t) => {
    const name = text(p.name) ?? t('unnamedProject');
    // The two numbers are missing when the project count could not be read in time.
    return typeof p.used === 'number' && typeof p.max === 'number'
      ? t('PROJECT_OPENED_BY_REQUEST.messageWithSlots', { name, used: p.used, max: p.max })
      : t('PROJECT_OPENED_BY_REQUEST.message', { name });
  },
  PROJECT_DELETED: project('PROJECT_DELETED'),
  PROJECT_RESTORED: project('PROJECT_RESTORED'),
  PROJECT_PURGE_WARNING: (p, t) =>
    typeof p.hours === 'number' ? t('PROJECT_PURGE_WARNING.message', { name: text(p.name) ?? t('unnamedProject'), hours: p.hours }) : null,
};

/**
 * Title and message of a notification in the reader's language, from its kind and params. A row stored before those
 * existed, a kind this version does not know and a message that cannot be written show the stored English text.
 */
export function notificationText(n: StoredNotification, { t, list }: NotificationWriter): { title: string; message: string } {
  const stored = { title: n.title, message: n.message };
  if (!n.kind || !Object.prototype.hasOwnProperty.call(WRITE, n.kind)) return stored;
  let failed = false;
  // next-intl answers with the fallback of lib/i18n/config.ts when a message is missing or broken.
  const write = (key: string, values?: Values) => {
    const out = t(key, values);
    if (!out || out === `notifications.${key}`) failed = true;
    return out;
  };
  const title = write(`${n.kind}.title`);
  const message = WRITE[n.kind](n.params ?? {}, write, list);
  return failed || !message ? stored : { title, message };
}
