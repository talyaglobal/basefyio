const resendSend = jest.fn();
const resendDomains = jest.fn();
jest.mock('resend', () => ({
  Resend: function () {
    return { emails: { send: resendSend }, domains: { list: resendDomains } };
  },
}));

import { EmailService } from './email.service';
import { escapeHtml, htmlToText } from './html-to-text';
import { inviteTemplate } from './templates/invite.template';
import { forgotPasswordTemplate } from './templates/forgot-password.template';

/** #302 (invitations in spam) and #311 (a reset mail that never came). */
function service() {
  const values: Record<string, unknown> = {
    appUrl: 'https://app.example.test',
    'resend.apiKey': 're_x',
    'resend.fromEmail': 'basefyio <noreply@example.test>',
    'resend.replyTo': 'support@example.test',
  };
  return new EmailService({ get: (k: string) => values[k] as any } as any, { increment: jest.fn() } as any);
}

beforeEach(() => {
  jest.clearAllMocks();
  resendSend.mockResolvedValue({ data: { id: 'm1' }, error: null });
});

describe('htmlToText', () => {
  it('keeps the words and the link targets, drops style, comments and Outlook blocks', () => {
    const text = htmlToText(`<html><head><style>.x{color:red}</style></head><body>
      <!--[if mso]><v:roundrect href="https://x">VML</v:roundrect><![endif]-->
      <h1>You&apos;ve been invited!</h1><p>Hello <strong>Ana</strong>,<br/>join &amp; build.</p>
      <a href="https://app.example.test/dashboard/team" style="color:blue">Accept Invitation &rarr;</a>
      <div>&#129309;</div></body></html>`);
    expect(text).toContain("You've been invited!");
    expect(text).toContain('Hello Ana,\njoin & build.');
    expect(text).toContain('Accept Invitation -> (https://app.example.test/dashboard/team)');
    expect(text).not.toMatch(/color|VML|<|&#/);
  });

  it('a bare URL link is written once', () => {
    expect(htmlToText('<a href="https://a.test/x">https://a.test/x</a>')).toBe('https://a.test/x');
  });
});

describe('every platform mail carries a plain-text part', () => {
  it('the invitation goes out with html and text, From and Reply-To set', async () => {
    const svc = service();
    await svc.sendTeamInvite('b@example.test', 'Bob', 'Ana', 'Acme');
    const sent = resendSend.mock.calls[0][0];
    expect(sent).toMatchObject({ from: 'basefyio <noreply@example.test>', replyTo: 'support@example.test', to: 'b@example.test' });
    expect(sent.text).toContain('Ana has invited you to join the Acme organization on basefyio');
    expect(sent.text).toContain('(https://app.example.test/dashboard/team)');
  });

  it('a name with markup cannot add links to the invitation', async () => {
    const svc = service();
    await svc.sendTeamInvite('b@example.test', 'Bob', '<a href="https://evil.test">Ana</a>', 'Acme');
    const { html } = resendSend.mock.calls[0][0];
    expect(html).not.toContain('href="https://evil.test"');
    expect(html).toContain('&lt;a href=&quot;https://evil.test&quot;&gt;');
    expect(escapeHtml(`<"'&>`)).toBe('&lt;&quot;&#39;&amp;&gt;');
  });

  it('the template itself still renders the accept link', () => {
    const html = inviteTemplate({ invitedUsername: 'B', inviterUsername: 'A', teamName: 'T', acceptUrl: 'https://u.test/a', dashboardUrl: 'https://u.test/d' });
    expect(html).toContain('href="https://u.test/a"');
  });
});

describe('forgot password on a Google or GitHub account (#311)', () => {
  it('sends a notice that says how the account signs in', async () => {
    const svc = service();
    await svc.sendSocialAccountResetNotice('g@example.test', 'Gül', 'github');
    const sent = resendSend.mock.calls[0][0];
    expect(sent.subject).toBe('How you sign in to basefyio');
    expect(sent.text).toContain('Your account was created with GitHub');
    expect(sent.text).toContain('(https://app.example.test/login)');
  });
});

describe('reset mail button (#311)', () => {
  it('draws the reset link as a bulletproof button with inline styles and an Outlook shape', () => {
    const html: string = forgotPasswordTemplate({ displayName: 'Ana', resetUrl: 'https://app.example.test/reset?t=1', expiresInMinutes: 30 });
    expect(html).toContain('bgcolor="#2563eb"');
    expect(html).toContain('<v:roundrect');
    expect(html).toMatch(/<a href="https:\/\/app\.example\.test\/reset\?t=1" target="_blank" style="display: inline-block; background-color: #2563eb;[^"]*">Reset Password<\/a>/);
    expect(html).not.toContain('class="cta-button"');
    expect(htmlToText(html)).toContain('Reset Password (https://app.example.test/reset?t=1)');
  });
});
