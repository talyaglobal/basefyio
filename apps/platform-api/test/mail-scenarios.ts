/**
 * Every mail the platform sends to a customer or visitor, rendered through its real send site with
 * fixed inputs; only the transport and the database are doubles, so nothing can leave the process.
 * Used by src/modules/email/mail-*.spec.ts.
 */
import { execFileSync } from 'child_process';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { EmailService } from '../src/modules/email/email.service';
import { FeedbackNotifierService } from '../src/modules/feedback/feedback-notifier.service';
import { PlanUsageAlertsService } from '../src/modules/billing/plan-usage-alerts.service';
import { FunctionQuotaAlertsService } from '../src/modules/edge-functions/function-quota-alerts.service';
import { FunctionAlertsService } from '../src/modules/edge-functions/function-alerts.service';
import { PlatformMfaService } from '../src/modules/auth/platform-mfa.service';
import { StatusSubscriptionsService } from '../src/modules/platform-status/status-subscriptions.service';
import { AnnouncementMailService } from '../src/modules/announcement-mail/announcement-mail.service';
import { Logger } from '@nestjs/common';
import { stripeDailySummaryTemplate } from '../src/modules/email/templates/stripe-daily-summary.template';

export interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** The moment every scenario runs at. The caller freezes `Date` to it. */
export const NOW = new Date('2026-12-23T10:00:00Z');
const TO = 'ada@example.test';
const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
const HOUR = 3_600_000;

const CONFIG: Record<string, unknown> = {
  'mail.transport': 'resend',
  'mail.from': 'basefyio <noreply@example.test>',
  'resend.replyTo': 'support@example.test',
  appUrl: 'https://app.example.test',
  publicApiUrl: 'https://api.example.test',
  announcementMail: { enabled: true, mode: 'live', paceMs: 0, maxPerRun: 200, lookbackDays: 14, unsubscribeSecret: 'secret' },
};
const config = { get: (k: string) => CONFIG[k] } as any;

export interface Scenario {
  name: string;
  run(w: World): Promise<unknown>;
}

export interface World {
  email: EmailService;
  sent: SentMail[];
  locale: string | null;
}

/** An EmailService whose transport only records. `locale` is the saved language of every account. */
export function world(locale: string | null = null): World {
  Logger.overrideLogger(false);
  const sent: SentMail[] = [];
  const row = { id: 'u1', email: TO, locale };
  const prisma = { user: { findUnique: async () => row, findFirst: async () => row } };
  const email = new (EmailService as any)(config, undefined, prisma) as EmailService;
  Object.assign(email as any, {
    logger: quiet,
    smtp: {
      sendMail: async (m: any) => {
        sent.push({ to: m.to, subject: m.subject, html: m.html, text: m.text });
        return { messageId: 'm1' };
      },
    },
  });
  return { email, sent, locale };
}

const kv = () => {
  const store = new Map<string, string>();
  const api = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => (store.set(k, v), 'OK'),
    incr: async () => 1,
    incrby: async () => 1,
    expire: async () => 1,
    smembers: async () => [...store.keys()].filter((k) => k.startsWith('fn!')).map((k) => k.slice(3)),
    sadd: async (_k: string, v: string) => void store.set(`fn!${v}`, '1'),
    srem: async (_k: string, v: string) => void store.delete(`fn!${v}`),
  };
  return { durable: () => api, getDurableClient: () => api, getClient: () => api } as any;
};

const owners = { findMany: async () => [{ user: { email: TO } }] };

const planUsage = (metric: string, label: string, unit: 'count' | 'bytes', level: string, current: string, limit: string): Scenario => ({
  name: `plan usage: ${metric}, ${level}`,
  run: ({ email }) => {
    const metrics = [{ metric, label, unit, current, limit, percent: 90, level, mode: 'enforce', blocking: false, wouldBlock: false }];
    const enforcement = { teamState: async () => ({ planDisplayName: 'Free', exempt: false, metrics }) };
    return new PlanUsageAlertsService({ teamMember: owners } as any, kv(), email, enforcement as any).alertTeam('t1', 'Acme & Co', NOW);
  },
});

const functionQuota = (used: number): Scenario => ({
  name: `function quota: ${used}`,
  run: ({ email }) => {
    const prisma = {
      teamMember: owners,
      project: { findFirst: async () => ({ name: 'Shop', teamId: 't1', team: { name: 'Acme & Co' } }) },
      subscription: { findUnique: async () => ({ plan: { displayName: 'Free', name: 'free' } }) },
    };
    const limits = { forProject: async () => ({ invocationsMonth: 100_000 }) };
    return new FunctionQuotaAlertsService(prisma as any, {} as any, limits as any, {} as any, email, kv()).alertProject('p1', used, '202612');
  },
});

function functionAlerts(email: EmailService, windows: any[] = [], emails: string[] = []) {
  const settings = {
    projectId: 'p1', notifyOwners: emails.length === 0, emails, webhookUrl: null, webhookSecretEnc: null,
    errorRateEnabled: true, errorRatePct: 10, errorMinCalls: 20, failedSchedules: true, quota: true, updatedAt: null,
  };
  const prisma = {
    teamMember: owners,
    project: { findFirst: async () => ({ name: 'Shop <db>', teamId: 't1' }) },
    edgeFunctionAlertSettings: { findUnique: async () => settings, findMany: async () => [settings] },
    edgeFunction: { findFirst: async () => ({ slug: 'hello' }) },
    edgeFunctionSchedule: { findFirst: async () => ({ cron: '0 3 * * *', timezone: 'Europe/Istanbul' }) },
  };
  const svc: any = new FunctionAlertsService(
    prisma as any, { serverEnabled: () => true } as any, { errorWindow: async () => windows.shift() ?? [] } as any, config, email, kv(),
  );
  svc.open = async () => undefined;
  return svc as FunctionAlertsService;
}
const scheduleFailure = (attempts: number) => ({
  projectId: 'p1', functionId: 'f1', scheduleId: 's1', status: 'error', httpStatus: 500, error: '500 <x>', attempts,
});

const feedback = (name: string, change: any): Scenario => ({
  name: `feedback update: ${name}`,
  run: ({ email, locale }) => {
    const prisma = { user: { findUnique: async () => ({ email: TO, locale }) } };
    const svc: any = new FeedbackNotifierService(prisma as any, email, { publish: async () => undefined } as any, {} as any);
    svc.logger = quiet;
    return svc.deliver({ id: 'f1', userId: 'u1', title: 'Charts <b>are</b> empty' }, 'root', change);
  },
});

const AUTO_CLOSED = {
  name: 'feedback update: closed automatically',
  run: async ({ email, locale }: World) => {
    const prisma = {
      user: { findUnique: async () => ({ email: TO, locale }) },
      feedback: {
        findMany: async () => [{ id: 'f1', userId: 'u1', title: 'Charts are empty', status: 'DONE', doneAt: new Date(NOW.getTime() - 100 * HOUR) }],
        updateMany: async () => ({ count: 1 }),
      },
    };
    const svc: any = new FeedbackNotifierService(prisma as any, email, { publish: async () => undefined } as any, { isLeader: () => true } as any);
    svc.logger = quiet;
    await svc.autoClose();
  },
};

const mfa = (change: 'enabled' | 'disabled'): Scenario => ({
  name: `two-factor ${change}`,
  run: async ({ email }) => {
    const svc: any = Object.create(PlatformMfaService.prototype);
    svc.email = email;
    svc.notify(TO, change);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  },
});

function statusService(email: EmailService, locale: string | null) {
  const row = { id: 's1', email: TO, token: 'tok', confirmedAt: NOW, unsubscribedAt: null, locale };
  const prisma = {
    platformStatusSubscriber: {
      findUnique: async () => null,
      upsert: async () => row,
      findMany: async () => [row],
      updateMany: async () => ({ count: 1 }),
    },
  };
  const svc: any = new StatusSubscriptionsService(prisma as any, kv(), email);
  svc.logger = quiet;
  svc.statusPageUrl = () => 'https://status.example.test/';
  svc.apiUrl = (p: string) => `https://api.example.test/subscriptions/${p.replace(/token=[0-9a-f]{48}/, 'token=tok')}`;
  return svc as StatusSubscriptionsService;
}
const INCIDENT = {
  id: 'i1', title: 'Sign-in <slow>', status: 'INVESTIGATING', impact: 'MAJOR', components: ['api', 'auth'],
  startedAt: '2026-12-23T08:05:00.000Z', resolvedAt: null, excludedFromSlo: false, updates: [{ text: 'Looking & fixing.' }],
};
const incident = (name: string, event: 'opened' | 'updated' | 'resolved', change: any): Scenario => ({
  name: `status incident: ${name}`,
  run: ({ email, locale }) =>
    statusService(email, locale).notifyIncident({ ...INCIDENT, ...change } as any, event, { api: 'API', auth: 'Auth' }),
});

const CHANGELOG = Array.from({ length: 8 }, (_, i) => ({
  slug: `release-${i}`, date: '2026-12-20', title: `Entry ${i} & more`, kind: i % 2 ? 'improvement' : 'feature',
  version: i === 3 ? undefined : `v5.18.${i}`, summary: i === 2 ? undefined : `Summary <${i}>`,
}));
const news = (name: string, count: number, firstName: string | null): Scenario => ({
  name: `product news: ${name}`,
  run: ({ email, locale }) => {
    const user = { id: 'u1', email: TO, firstName, locale, createdAt: new Date('2026-01-01'), marketingOptOutAt: null, marketingConsentAt: new Date('2026-01-01') };
    const prisma = {
      user: { count: async () => 0, findMany: async () => [user], findUnique: async () => user, findFirst: async () => user },
      announcementMailLog: { findMany: async () => [], createMany: async () => ({ count: 1 }) },
    };
    return new AnnouncementMailService(prisma as any, email, config).run({ now: NOW, changelog: CHANGELOG.slice(0, count) });
  },
});

/** (a) Mail to a customer or visitor: written in the recipient's language. */
export const CUSTOMER_MAILS: Scenario[] = [
  { name: 'sign-up code, named', run: ({ email }) => email.sendSignupVerifyEmail(TO, '123456', 'Ada') },
  { name: 'sign-up code, no name', run: ({ email }) => email.sendSignupVerifyEmail(TO, '123456') },
  { name: 'student code', run: ({ email }) => email.sendStudentVerifyEmail(TO, '123456') },
  { name: 'welcome', run: ({ email }) => email.sendWelcome(TO, 'Ada') },
  { name: 'sign-in notice', run: ({ email }) => email.sendSignInNotification(TO, 'Ada', { ipAddress: '203.0.113.9', userAgent: 'Firefox/140' }) },
  { name: 'sign-in notice, no details', run: ({ email }) => email.sendSignInNotification(TO, 'Ada') },
  { name: 'password reset', run: ({ email }) => email.sendPasswordResetLink(TO, 'Ada', 'tok', 30) },
  { name: 'social account reset, Google', run: ({ email }) => email.sendSocialAccountResetNotice(TO, 'Ada <x>', 'google') },
  { name: 'social account reset, GitHub', run: ({ email }) => email.sendSocialAccountResetNotice(TO, "Ada O'Neil", 'github') },
  { name: 'data export ready', run: ({ email }) => email.sendAccountExportReady(TO, { displayName: 'Ada & Co', exportId: 'e1', expiresAt: new Date('2026-12-30T14:05:00Z') }) },
  { name: 'data export code', run: ({ email }) => email.sendAccountExportCode(TO, 'Ada', '123456') },
  mfa('enabled'),
  mfa('disabled'),
  { name: 'team invite, has an account', run: ({ email }) => email.sendTeamInvite(TO, 'Ada', "Grace O'Neil", 'Acme & Co', false) },
  { name: 'team invite, no account', run: ({ email }) => email.sendTeamInvite(TO, 'ada', 'Grace <x>', 'Acme & Co', true) },
  { name: 'payment failed', run: ({ email }) => email.sendPaymentFailed(TO, { teamName: 'Acme & Co', planName: 'Pro', amount: '1234.50 USD', actionRequired: false, freezeOn: '2026-12-30' }) },
  { name: 'payment failed, no date', run: ({ email }) => email.sendPaymentFailed(TO, { teamName: 'Acme & Co', planName: 'Pro', amount: '20.00 USD', actionRequired: false }) },
  { name: 'payment needs confirming', run: ({ email }) => email.sendPaymentFailed(TO, { teamName: 'Acme & Co', planName: 'Pro', amount: '20.00 USD', actionRequired: true }) },
  { name: 'account frozen', run: ({ email }) => email.sendAccountFrozen(TO, { teamName: 'Acme & Co', planName: 'Pro' }) },
  ...(['warning', 'limit'] as const).flatMap((level) => [
    planUsage('api_requests', 'API requests this month', 'count', level, '45000', '50000'),
    planUsage('egress', 'Egress this month', 'bytes', level, '4831838208', '5368709120'),
    planUsage('mau', 'Monthly active users', 'count', level, '900', '1000'),
    planUsage('db_size', 'Database size', 'bytes', level, '471859200', '524288000'),
  ]),
  functionQuota(85_000),
  functionQuota(100_250),
  { name: 'project sleep warning, 3 days', run: ({ email }) => email.sendProjectSleepWarning(TO, 'Shop', 'p1', 11, 3) },
  { name: 'project sleep warning, 1 day', run: ({ email }) => email.sendProjectSleepWarning(TO, 'Shop', 'p1', 1, 1) },
  { name: 'project deactivated', run: ({ email }) => email.sendProjectAsleep(TO, 'Shop', 'p1', 14) },
  { name: 'project deactivated, 1 day', run: ({ email }) => email.sendProjectAsleep(TO, 'Shop', 'p1', 1) },
  { name: 'trash purge warning, 5 hours', run: ({ email }) => email.sendProjectPurgeWarning(TO, 'Shop <db>', 5) },
  { name: 'trash purge warning, 1 hour', run: ({ email }) => email.sendProjectPurgeWarning(TO, 'Shop', 1) },
  {
    name: 'function alert: error rate, then recovered',
    run: async ({ email }) => {
      const svc = functionAlerts(email, [[{ projectId: 'p1', slug: 'hello', calls: 40, serverErrors: 5 }], [{ projectId: 'p1', slug: 'hello', calls: 30, serverErrors: 1 }]]);
      await svc.checkErrorRates();
      await svc.checkErrorRates();
    },
  },
  { name: 'function alert: schedule failed once', run: ({ email }) => functionAlerts(email).scheduleFailed(scheduleFailure(1)) },
  { name: 'function alert: schedule failed 3 times', run: ({ email }) => functionAlerts(email).scheduleFailed(scheduleFailure(3)) },
  { name: 'function alert: quota 80%', run: ({ email }) => functionAlerts(email, [], [TO]).quota('p1', 80, 85_000, 100_000) },
  { name: 'function alert: quota 100%', run: ({ email }) => functionAlerts(email, [], [TO]).quota('p1', 100, 100_250, 100_000) },
  { name: 'function alert: test', run: ({ email }) => functionAlerts(email).test('p1', undefined) },
  feedback('comment and status', { actorName: 'Ops & Co', comments: ['Fixed.\nPlease <check>.'], status: { from: 'IN_PROGRESS', to: 'DONE' } }),
  feedback('awaiting reply', { actorName: 'Ops', status: { from: 'OPEN', to: 'AWAITING_REPLY' } }),
  feedback('edited', { actorName: 'Ops', edited: true }),
  AUTO_CLOSED,
  { name: 'status subscription: confirm', run: ({ email, locale }) => statusService(email, locale).subscribe(TO) },
  incident('opened', 'opened', {}),
  incident('updated, no impact', 'updated', { status: 'IDENTIFIED', impact: 'NONE', components: [] }),
  incident('monitoring', 'updated', { status: 'MONITORING', impact: 'MINOR', updates: [] }),
  incident('resolved', 'resolved', { status: 'RESOLVED', impact: 'CRITICAL', resolvedAt: '2026-12-23T09:30:00.000Z' }),
  incident('maintenance', 'opened', { excludedFromSlo: true }),
  { name: 'job application received', run: ({ email }) => email.sendJobApplicationReceived(TO, { fullName: "Ada O'Neil", role: 'Engineer & more', reference: 'BF-ABC123', privacyUrl: 'https://example.test/careers/privacy' }) },
  { name: 'enterprise request received', run: ({ email }) => email.sendEnterpriseInquiryReceived(TO, { reference: 'EQ-XYZ789' }) },
  news('one entry', 1, 'Ada'),
  news('two entries', 2, null),
  news('eight entries', 8, 'Ada <x>'),
  news('seven entries', 7, null),
];

/** (b) Mail to the operator, (c) mail of a customer's project, and the import mail: English in every setting. */
export const ENGLISH_MAILS: Scenario[] = [
  { name: 'feedback notification', run: ({ email }) => email.sendFeedbackNotification(TO, { displayName: 'Ada', email: TO, url: 'https://x.test', title: 'T', description: 'D', type: 'BUG', createdAt: 'today', attachments: [{ url: 'https://x.test/a', mimeType: 'image/png', kind: 'image' }] }) },
  { name: 'job application notification', run: ({ email }) => email.sendJobApplicationNotification(TO, { role: 'R', reference: 'BF-1', fullName: 'Ada', email: TO, location: 'L', talentPoolConsent: true, receivedAt: 'now', consoleUrl: 'https://x.test' }) },
  { name: 'enterprise notification', run: ({ email }) => email.sendEnterpriseInquiryNotification(TO, { reference: 'EQ-1', receivedAt: 'now', name: 'Ada', email: TO, company: 'Acme', building: 'B' }) },
  { name: 'stripe daily summary', run: ({ email }) => email.sendRawHtml(TO, 'Report', stripeDailySummaryTemplate({ date: 'today', totalRevenue: '$1.00', totalGross: '$1.00', totalFees: '$0.00', mrr: '$1.00', activeSubscriptions: 1, pastDueSubscriptions: 0, canceledSubscriptions: 0, totalCustomers: 1, recentCharges: [], recentInvoices: [], activeSubscriptionsList: [] } as any)) },
  { name: 'imported user credentials', run: ({ email }) => email.sendImportedUserCredentials(TO, 'ada', 'pw', 'Shop', 'tok') },
  { name: 'project verify e-mail', run: ({ email }) => email.sendProjectVerifyEmail(TO, 'Shop', '123456', 'https://x.test/v') },
  { name: 'project reset password', run: ({ email }) => email.sendProjectResetPassword(TO, 'Shop', '123456') },
  { name: 'project welcome', run: ({ email }) => email.sendProjectWelcome(TO, 'Shop') },
  { name: 'project invite', run: ({ email }) => email.sendProjectInviteUser(TO, 'Shop', 'https://x.test/i') },
  { name: 'project magic link', run: ({ email }) => email.sendProjectMagicLink(TO, 'Shop', 'https://x.test/m', '123456') },
  { name: 'project change e-mail', run: ({ email }) => email.sendProjectChangeEmail(TO, 'new@example.test', 'Shop', '123456', 'https://x.test/c') },
  { name: 'project reauth', run: ({ email }) => email.sendProjectReauth(TO, 'Shop', '123456') },
];

/** Runs one scenario and returns what would have left. The machine's local sign-in time becomes a constant. */
export async function render(s: Scenario, locale: string | null = null): Promise<SentMail[]> {
  const w = world(locale);
  await s.run(w);
  const local = NOW.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  const fix = (t: string) => t.split(local).join('Dec 23, 2026, 10:00 AM');
  return w.sent.map((m) => ({ ...m, html: fix(m.html), text: fix(m.text) }));
}

/** The messages of the pseudo-locale, made from the English catalogs like `scripts/i18n/pseudo.mjs` does. */
export function pseudoMessages(): Record<string, string> {
  const code = `
    import fs from 'node:fs';
    import { pseudoMessage } from ${JSON.stringify(pathToFileURL(join(__dirname, '../../../scripts/i18n/pseudo.mjs')).href)};
    const dir = ${JSON.stringify(join(__dirname, '../messages/en'))};
    const out = {};
    const walk = (node, path) => Object.entries(node).forEach(([k, v]) =>
      typeof v === 'string' ? (out[path + '.' + k] = pseudoMessage(v)) : walk(v, path + '.' + k));
    for (const f of fs.readdirSync(dir)) walk(JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8')), f.slice(0, -5));
    process.stdout.write(JSON.stringify(out));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));
}
