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

describe('careers mails', () => {
  const evil = '<img src=x onerror=alert(1)><a href="https://evil.test">x</a>';

  it('the new-application mail escapes every applicant value, links only http(s), attaches nothing', async () => {
    const svc = service();
    await svc.sendJobApplicationNotification('hire@example.test', {
      role: 'Backend Engineer',
      reference: 'BF-ABC123',
      fullName: evil,
      email: 'ana@example.test',
      location: '<b>Izmir</b>',
      phone: null,
      githubUrl: 'https://github.com/ana" onmouseover="x',
      linkedinUrl: null,
      websiteUrl: 'javascript:alert(1)',
      talentPoolConsent: true,
      receivedAt: '15 Dec 2026, 10:00 UTC',
      consoleUrl: 'https://admin.example.test/console/careers?application=1',
    });
    const sent = resendSend.mock.calls[0][0];
    expect(sent.subject).toBe('New application: Backend Engineer (BF-ABC123)');
    expect(sent.html).not.toContain('<img');
    expect(sent.html).not.toContain('href="https://evil.test"');
    expect(sent.html).not.toContain('href="javascript:');
    expect(sent.html).not.toContain('" onmouseover="');
    expect(sent.html).toContain('&lt;b&gt;Izmir&lt;/b&gt;');
    expect(sent).not.toHaveProperty('attachments');
    expect(sent.text).toContain('BF-ABC123');
    expect(sent.text).toContain('(https://admin.example.test/console/careers?application=1)');
  });

  it('the applicant copy escapes the name, carries the reference and the privacy link in a text part too', async () => {
    const svc = service();
    await svc.sendJobApplicationReceived('ana@example.test', {
      fullName: evil,
      role: 'Open application',
      reference: 'BF-XYZ789',
      privacyUrl: 'https://example.test/careers/privacy',
    });
    const sent = resendSend.mock.calls[0][0];
    expect(sent.to).toBe('ana@example.test');
    expect(sent.subject).toBe('We received your application (BF-XYZ789)');
    expect(sent.html).not.toContain('<img');
    expect(sent.text).toContain('BF-XYZ789');
    expect(sent.text).toContain('What happens next');
    expect(sent.text).toContain('(https://example.test/careers/privacy)');
  });
});

describe('enterprise inquiry mails', () => {
  const evil = '<img src=x onerror=alert(1)>';

  it('the sales mail escapes every requester value, keeps line breaks, shows option labels', async () => {
    const svc = service();
    await svc.sendEnterpriseInquiryNotification('sales@example.test', {
      reference: 'EQ-ABC123',
      receivedAt: '22 Dec 2026, 10:00 UTC',
      name: evil,
      email: 'ana@example.test',
      company: `${evil}\nAcme`,
      building: `Line one ${evil}\nline two`,
      stack: '<script>alert(1)</script>',
      projects: '100+',
      databaseSize: 'over-1tb',
      apiRequests: null,
      monthlyActiveUsers: 'unsure',
      startWhen: '1-3-months',
      compliance: 'EU only <b>now</b>',
    });
    const sent = resendSend.mock.calls[0][0];
    expect(sent.subject).toBe('Enterprise inquiry: <img src=x onerror=alert(1)> Acme (EQ-ABC123)');
    expect(sent.html).not.toContain(evil);
    expect(sent.html).not.toContain('<img');
    expect(sent.html).not.toContain('<script');
    expect(sent.html).not.toContain('<b>now');
    expect(sent.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(sent.html).toContain('line two');
    expect(sent.html).toMatch(/&gt;<br \/>line two/);
    expect(sent.html).toContain('More than 100');
    expect(sent.html).toContain('Over 1 TB');
    expect(sent.html).toContain('In 1 to 3 months');
    expect(sent.html).not.toContain('href="mailto:');
    expect(sent.text).toContain('EQ-ABC123');
  });

  it('the requester copy carries the reference only, and its address stays out of the logs', async () => {
    const svc = service();
    const logged: string[] = [];
    jest.spyOn((svc as any).logger, 'log').mockImplementation((m: unknown) => logged.push(String(m)));
    await svc.sendEnterpriseInquiryReceived('ana@example.test', { reference: 'EQ-XYZ789' });
    const sent = resendSend.mock.calls[0][0];
    expect(sent.to).toBe('ana@example.test');
    expect(sent.subject).toBe('We received your Enterprise request (EQ-XYZ789)');
    expect(sent.html).toContain('EQ-XYZ789');
    expect(sent.text).toContain('Enterprise assessment');
    expect(sent.html).not.toContain('Ana');
    expect(sent.html).not.toContain('Acme');
    expect(logged.join('\n')).toContain('requester EQ-XYZ789');
    expect(logged.join('\n')).not.toContain('ana@example.test');
  });
});
