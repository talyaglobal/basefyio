import { ProjectSdkAuthService } from '../projects/project-sdk-auth.service';
import { SupabaseAuthCompatService } from '../projects/supabase-auth-compat.service';
import { EmailService } from './email.service';
import { stripeDailySummaryTemplate } from './templates/stripe-daily-summary.template';

/** What a user typed (names, addresses, project names, feedback) appears in a mail as text, never as markup. */
const TO = 'ada@example.test';
const X = `<a href="https://x.test">x</a> & "q"\r\nBcc: eve@x.test`;
const SAFE = '&lt;a href=&quot;https://x.test&quot;&gt;x&lt;/a&gt; &amp; &quot;q&quot;';

function mailer() {
  const sent: Array<{ subject: string; html: string }> = [];
  const config = { get: (k: string) => (k === 'appUrl' ? 'https://app.example.test' : undefined) };
  const email = new EmailService(config as any);
  Object.assign(email as any, {
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    smtp: { sendMail: async (m: any) => (sent.push(m), { messageId: 'm' }) },
  });
  return { email, sent };
}

/** The mail, and how many places of its HTML show the hostile value. */
const MAILS: Array<[string, (e: EmailService) => Promise<unknown>, number]> = [
  ['sign-up code: first name', (e) => e.sendSignupVerifyEmail(TO, '123456', X), 1],
  ['welcome: name twice, address', (e) => e.sendWelcome(X, X), 3],
  ['sign-in notice: name, address, browser', (e) => e.sendSignInNotification(TO, X, { ipAddress: X, userAgent: X }), 3],
  ['password reset: name', (e) => e.sendPasswordResetLink(TO, X, 'tok', 30), 1],
  ['social account reset: name', (e) => e.sendSocialAccountResetNotice(TO, X, 'google'), 1],
  ['data export ready: name', (e) => e.sendAccountExportReady(TO, { displayName: X, exportId: 'e1', expiresAt: new Date() }), 1],
  ['data export code: name', (e) => e.sendAccountExportCode(TO, X, '123456'), 1],
  ['project sleep warning', (e) => e.sendProjectSleepWarning(TO, X, 'p1', 11, 3), 1],
  ['project deactivated', (e) => e.sendProjectAsleep(TO, X, 'p1', 14), 1],
  ['trash purge warning', (e) => e.sendProjectPurgeWarning(TO, X, 5), 1],
  ['imported user: name twice, project, password', (e) => e.sendImportedUserCredentials(TO, X, X, X, 'tok'), 4],
  [
    'feedback to us: name, address, page, title, text, attachment',
    (e) =>
      e.sendFeedbackNotification(TO, {
        displayName: X, email: X, url: X, title: X, description: X, type: 'BUG', createdAt: 'today', attachments: [{ url: X, mimeType: 'image/png', kind: 'image' }],
      }),
    6,
  ],
  ['project: verify, name and link twice', (e) => e.sendProjectVerifyEmail(TO, X, '123456', X), 3],
  ['project: reset password, address and name', (e) => e.sendProjectResetPassword(X, X, '123456'), 2],
  ['project: welcome, name three times and address', (e) => e.sendProjectWelcome(X, X), 4],
  ['project: invite, name and link', (e) => e.sendProjectInviteUser(TO, X, X), 2],
  ['project: magic link, name twice and link', (e) => e.sendProjectMagicLink(TO, X, X, '123456'), 3],
  ['project: change e-mail, name, new address and link', (e) => e.sendProjectChangeEmail(TO, X, X, '123456', X), 3],
  ['project: reauth, name and address', (e) => e.sendProjectReauth(X, X, '123456'), 2],
  [
    'daily summary: customers, plan, invoice link',
    (e) =>
      e.sendRawHtml(
        TO,
        'Report',
        stripeDailySummaryTemplate({
          date: 'today', totalRevenue: '$1', totalGross: '$1', totalFees: '$0', mrr: '$1',
          activeSubscriptions: 1, pastDueSubscriptions: 0, canceledSubscriptions: 0, totalCustomers: 1,
          recentCharges: [{ date: 'd', customer: X, amount: '$1', status: 'paid' }],
          recentInvoices: [{ number: 'N', customer: X, amount: '$1', status: 'open', url: X }],
          activeSubscriptionsList: [{ customer: X, plan: X, amount: '$1', periodEnd: 'd' }],
        }),
      ),
    5,
  ],
  [
    "a project's invite without a template of its own",
    async (e) => {
      const sdkAuth: any = Object.create(ProjectSdkAuthService.prototype);
      Object.assign(sdkAuth, { email: e, authConfig: { getRaw: async () => ({}) } });
      let mail: Promise<unknown> | undefined;
      const compat: any = Object.create(SupabaseAuthCompatService.prototype);
      compat.sdkAuth = { sendProjectEmail: (...args: unknown[]) => (mail = sdkAuth.sendProjectEmail(...args)) };
      compat.sendLinkMail({ id: 'p1', name: X }, { email_otp: '1', hashed_token: 'h', redirect_to: 'https://x.test', action_link: X }, 'invite', TO, {});
      await mail;
    },
    3,
  ],
];

it.each(MAILS)('%s', async (_name, send, places) => {
  const { email, sent } = mailer();
  await send(email);
  expect(sent).toHaveLength(1);
  const [{ html, subject }] = sent;
  expect(html).not.toContain('<a href="https://x.test">');
  expect(html).not.toContain('"q"');
  expect(html).not.toMatch(/&amp;(amp|lt|gt|quot|#39);/);
  expect(html.split(SAFE)).toHaveLength(places + 1);
  expect(subject).not.toMatch(/[\r\n]/);
  expect(subject).not.toMatch(/&(amp|lt|quot);/);
});

it('a team invite shows each name once escaped, and plain in the subject', async () => {
  const { email, sent } = mailer();
  await email.sendTeamInvite(TO, 'Ada', 'Tom & Jerry', X);
  expect(sent[0].html).toContain('<strong>Tom &amp; Jerry</strong>');
  expect(sent[0].html).not.toContain('<a href="https://x.test">');
  expect(sent[0].html).not.toMatch(/&amp;(amp|lt|gt|quot|#39);/);
  expect(sent[0].subject).toContain('Tom & Jerry invited you to join <a href="https://x.test">x</a> & "q" Bcc: eve@x.test');
});
