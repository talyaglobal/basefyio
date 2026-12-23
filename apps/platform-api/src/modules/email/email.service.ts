import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import * as nodemailer from 'nodemailer';
import { smtpTransportOptions } from './smtp-options';
import { RelayRouter } from './mail-relay';
import {
  getTsmartsendDomain,
  sendViaTsmartsend,
  setTsmartsendDomainTracking,
  TSMARTSEND_KEY_IS_BAD,
  TsmartsendError,
  TsmartsendTarget,
} from './tsmartsend.client';
import { MetricsService } from '../health/metrics.service';
import { PrismaService } from '../../prisma/prisma.service';
import { mailDateTime } from './i18n/mail-format';
import { mailLocales, pickMailLocale, type MailRecipient } from './i18n/mail-locale';
import { mailText } from './i18n/mail-text';
import { welcomeTemplate } from './templates/welcome.template';
import { signInTemplate } from './templates/signin.template';
import { inviteTemplate } from './templates/invite.template';
import { feedbackTemplate, feedbackUpdateTemplate } from './templates/feedback.template';
import { passwordResetTemplate } from './templates/password-reset.template';
import { forgotPasswordTemplate } from './templates/forgot-password.template';
import { projectVerifyEmailTemplate } from './templates/project-verify-email.template';
import { projectResetPasswordTemplate } from './templates/project-reset-password.template';
import { projectWelcomeTemplate } from './templates/project-welcome.template';
import {
  projectAsleepTemplate,
  projectSleepWarningTemplate,
} from './templates/project-sleep.template';
import { projectInviteUserTemplate } from './templates/project-invite-user.template';
import { projectMagicLinkTemplate } from './templates/project-magic-link.template';
import { projectChangeEmailTemplate } from './templates/project-change-email.template';
import { projectReauthTemplate } from './templates/project-reauth.template';
import { signupVerifyEmailTemplate } from './templates/signup-verify-email.template';
import { planUsageTemplate, type PlanUsageData } from './templates/plan-usage.template';
import { accountFrozenTemplate, paymentFailedTemplate } from './templates/billing-payment.template';
import { projectPurgeWarningTemplate } from './templates/project-trash.template';
import { socialAccountResetTemplate } from './templates/social-account-reset.template';
import { accountExportCodeTemplate, accountExportReadyTemplate } from './templates/account-export.template';
import { describeChange, type FeedbackChange } from '../feedback/feedback-notify';
import { escapeHtml, htmlToText } from './html-to-text';
import {
  jobApplicationNotificationTemplate,
  jobApplicationReceivedTemplate,
  oneLine,
  type JobApplicationNotificationData,
  type JobApplicationReceivedData,
} from './templates/job-application.template';
import {
  enterpriseInquiryNotificationTemplate,
  enterpriseInquiryReceivedTemplate,
  type EnterpriseInquiryNotificationData,
  type EnterpriseInquiryReceivedData,
} from './templates/enterprise-inquiry.template';

@Injectable()
export class EmailService implements OnModuleInit {
  /** Provider errors that mean the key is unusable, as opposed to limited. */
  private static readonly KEY_IS_BAD = new Set(['invalid_api_key', 'missing_api_key']);

  private readonly logger = new Logger(EmailService.name);
  private resend: Resend | null = null;
  /** Set when MAIL_TRANSPORT=smtp: platform mail goes to this server instead of the HTTP API. */
  private smtp: nodemailer.Transporter | null = null;
  /** Set when the transport is tsmartsend: platform mail goes to its HTTP API with this key. */
  private tsmartsend: TsmartsendTarget | null = null;
  /** Optional second route for recipients the primary route cannot reach (MAIL_RELAY_*). */
  private relay: nodemailer.Transporter | null = null;
  private relayRouter: RelayRouter | null = null;
  private relayFrom: string | null = null;
  private readonly trackingPolicy: 'off' | 'keep';
  private readonly fromEmail: string;
  private readonly replyTo: string;
  private readonly appUrl: string;

  /**
   * What we last knew about whether mail can actually leave.
   *
   * 'unchecked' until the startup probe answers. Kept so /health can say so:
   * a dead provider key rejected every send for weeks while the only sign was
   * an ERROR line in a log nobody reads, and the first person to notice was a
   * customer who never got a password reset.
   */
  private deliverability: {
    state: 'unchecked' | 'ok' | 'failing' | 'not-configured';
    detail?: string;
    checkedAt?: string;
  } = { state: 'unchecked' };

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly prisma?: PrismaService,
  ) {
    const transport = this.config.get<string>('mail.transport') || 'resend';
    if (transport === 'smtp') {
      const options = smtpTransportOptions(this.config);
      if (options) {
        this.smtp = nodemailer.createTransport(options);
      } else {
        this.deliverability = { state: 'not-configured' };
        this.logger.warn('MAIL_TRANSPORT=smtp but SMTP_HOST is empty — emails will not be sent');
      }
    } else {
      const apiKey = this.config.get<string>('resend.apiKey');
      if (apiKey && transport === 'tsmartsend') {
        this.tsmartsend = { apiKey, baseUrl: this.config.get<string>('resend.baseUrl') || null };
      } else if (apiKey) {
        this.resend = new Resend(apiKey);
      } else {
        this.deliverability = { state: 'not-configured' };
        this.logger.warn('No mail provider API key is set — emails will not be sent');
      }
    }
    const relayHost = (this.config.get<string>('mail.relay.host') || '').trim();
    if (relayHost) {
      const mode = String(this.config.get<string>('mail.relay.security') || 'starttls');
      const user = this.config.get<string>('mail.relay.user') || '';
      this.relay = nodemailer.createTransport({
        host: relayHost,
        port: Number(this.config.get<number>('mail.relay.port')) || (mode === 'tls' ? 465 : 587),
        secure: mode === 'tls',
        requireTLS: mode === 'starttls',
        ...(user ? { auth: { user, pass: this.config.get<string>('mail.relay.password') || '' } } : {}),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      } as nodemailer.TransportOptions);
      this.relayRouter = new RelayRouter({ mode: this.config.get<string>('mail.relay.for') || 'microsoft' });
      this.relayFrom = this.config.get<string>('mail.relay.from') || null;
      this.logger.log(`[EMAIL] Relay route on (${relayHost}) for: ${this.config.get<string>('mail.relay.for') || 'microsoft'}`);
    }
    this.fromEmail = this.config.get<string>('mail.from') || this.config.get<string>('resend.fromEmail')!;
    this.replyTo = this.config.get<string>('resend.replyTo')!;
    this.appUrl = this.config.get<string>('appUrl')!;
    this.trackingPolicy = this.config.get<string>('mail.tracking') === 'keep' ? 'keep' : 'off';
  }

  /**
   * Ask the provider whether the key works, once, at startup.
   *
   * Cheaper than discovering it on the first password reset, and it fails in
   * the one place an operator looks. Never throws: mail being down must not
   * stop the API from starting, since everything else still works.
   */
  async onModuleInit(): Promise<void> {
    if (this.smtp) {
      await this.probeSmtp();
      return;
    }
    if (this.tsmartsend) {
      await this.probeTsmartsend();
      return;
    }
    if (!this.resend) return;
    try {
      const probe = await this.resend.domains.list();
      if (probe.error) {
        // Only a refusal that means the KEY ITSELF is bad counts as mail being
        // down. The probe reads the domains endpoint, which a key can be
        // refused on for reasons that have nothing to do with sending — it may
        // be scoped to sending only, or its creator may lack a console right.
        // Listing those instead would mean a false 'mail is down' every time
        // the provider adds a new one, so the narrow list is the one that
        // condemns the key and everything else is treated as valid-but-limited.
        const err = String(probe.error.name ?? '');
        if (!EmailService.KEY_IS_BAD.has(err)) {
          this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
          this.logger.log(
            `[EMAIL] Provider key accepted (limited: ${err || 'unspecified'}) — mail can be sent`,
          );
          return;
        }
        this.markFailing(`${probe.error.name ?? 'error'} — ${probe.error.message ?? 'unknown'}`);
        return;
      }
      this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
      this.logger.log('[EMAIL] Provider key accepted — mail can be sent');
    } catch (err: any) {
      // A network blip at boot is not proof the key is bad, so say what
      // happened rather than condemning the key.
      this.deliverability = {
        state: 'unchecked',
        detail: `startup probe did not complete: ${err?.message ?? err}`,
        checkedAt: new Date().toISOString(),
      };
      this.logger.warn(`[EMAIL] Could not verify the provider key at startup: ${err?.message ?? err}`);
    }
  }

  /** SMTP: one connection + login at startup. A refused login condemns the settings; a network blip only says so. */
  private async probeSmtp(): Promise<void> {
    try {
      await this.smtp!.verify();
      this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
      this.logger.log('[EMAIL] SMTP server accepted the connection — mail can be sent');
    } catch (err: any) {
      const code = String(err?.code ?? '');
      if (code === 'EAUTH' || code === 'ETLS' || code === 'ESOCKET' && /certificate/i.test(String(err?.message))) {
        this.markFailing(`SMTP ${code}: ${err?.message ?? 'refused'}`);
        return;
      }
      this.deliverability = {
        state: 'unchecked',
        detail: `SMTP startup check did not complete: ${err?.message ?? err}`,
        checkedAt: new Date().toISOString(),
      };
      this.logger.warn(`[EMAIL] Could not verify the SMTP server at startup: ${err?.message ?? err}`);
    }
  }

  /**
   * tsmartsend: read the sender domain once at startup. It tells whether the
   * key works, whether the domain may send (SPF and DKIM found), and whether
   * open/click tracking is on. Tracking is a per-domain switch in tsmartsend
   * (there is no per-mail flag), and with it on every link of a password
   * reset or an invitation was rewritten through send.tsmart.ai/t/c/ and a
   * pixel was added: both count against the mail at Gmail (#302). So unless
   * MAIL_TRACKING=keep, the API switches both off here.
   */
  private async probeTsmartsend(): Promise<void> {
    const target = this.tsmartsend!;
    const domainName = EmailService.senderDomain(this.fromEmail);
    try {
      const domain = domainName ? await getTsmartsendDomain(target, domainName) : null;
      if (!domain) {
        this.markFailing(`sender domain ${domainName || '(none)'} is not a domain of the tsmartsend account`);
        return;
      }
      if (domain.status !== 'verified') {
        this.markFailing(`sender domain ${domain.name} is ${domain.status}: tsmartsend did not find its SPF and DKIM records`);
        return;
      }
      let trackingNote = 'tracking off';
      if (domain.open_tracking || domain.click_tracking) {
        if (this.trackingPolicy === 'keep') {
          trackingNote = `tracking kept (open ${!!domain.open_tracking}, click ${!!domain.click_tracking})`;
        } else {
          try {
            await setTsmartsendDomainTracking(target, domain.id, { open_tracking: false, click_tracking: false });
            this.logger.log(`[EMAIL] Switched open and click tracking off for ${domain.name}`);
          } catch (err: any) {
            trackingNote = `tracking still on: ${err?.message ?? err}`;
            this.logger.warn(
              `[EMAIL] Could not switch tracking off for ${domain.name} (${err?.message ?? err}). ` +
                'Links in platform mail are still rewritten through send.tsmart.ai; switch it off in tsmartSend → Domains.',
            );
          }
        }
      }
      this.deliverability = { state: 'ok', detail: `tsmartsend: ${domain.name} verified, ${trackingNote}`, checkedAt: new Date().toISOString() };
      this.logger.log(`[EMAIL] tsmartsend key accepted, ${domain.name} verified, ${trackingNote} — mail can be sent`);
    } catch (err: any) {
      if (err instanceof TsmartsendError && err.status > 0) {
        if (TSMARTSEND_KEY_IS_BAD.has(err.code)) {
          this.markFailing(err.message);
          return;
        }
        // A sending-only key cannot read /domains (restricted_api_key), or its
        // creator lacks a console right: the key still sends.
        if (err.status === 401 || err.status === 403) {
          this.deliverability = { state: 'ok', detail: `tsmartsend key limited (${err.code || err.status})`, checkedAt: new Date().toISOString() };
          this.logger.log(`[EMAIL] tsmartsend key accepted (limited: ${err.code || err.status}) — mail can be sent`);
          return;
        }
      }
      this.deliverability = {
        state: 'unchecked',
        detail: `startup probe did not complete: ${err?.message ?? err}`,
        checkedAt: new Date().toISOString(),
      };
      this.logger.warn(`[EMAIL] Could not verify the tsmartsend key at startup: ${err?.message ?? err}`);
    }
  }

  /** `basefyio <noreply@basefyio.com>` → `basefyio.com`. */
  private static senderDomain(from: string): string {
    const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
    return (addr.split('@')[1] ?? '').trim().toLowerCase();
  }

  private markFailing(detail: string): void {
    this.deliverability = { state: 'failing', detail, checkedAt: new Date().toISOString() };
    this.metrics?.increment('email_provider_rejected');
    this.logger.error(
      `[EMAIL] MAIL IS NOT BEING DELIVERED — the provider rejected the request: ${detail}. ` +
        'Password resets, team invitations and verification codes are all silently failing until this is fixed.',
    );
  }

  /** What /health reports, so a dead mail path is visible without reading logs. */
  getDeliverability(): { state: string; detail?: string; checkedAt?: string } {
    return this.deliverability;
  }

  /**
   * The one place that decides which language a mail is written in: the language the caller states,
   * else the one saved on the recipient's account, else the one stored with the invitation,
   * subscription or application, else English. A language that `I18N_EMAIL_LOCALES` does not list is
   * passed over. Nothing is looked up when English is the only one, or the stated one can be used.
   */
  async languageFor(to: string, recipient: MailRecipient = {}): Promise<string> {
    const enabled = mailLocales();
    if (enabled.every((l) => l === 'en')) return 'en';
    if (recipient.locale && enabled.includes(recipient.locale)) return recipient.locale;
    const saved = recipient.userLocale === undefined ? await this.savedLocale(to, recipient.userId) : recipient.userLocale;
    return pickMailLocale([saved, recipient.storedLocale], enabled);
  }

  /** `User.locale` of the recipient. A lookup that fails must not stop the mail. */
  private async savedLocale(to: string, userId?: string | null): Promise<string | null> {
    try {
      const user = await this.prisma?.user.findFirst({
        where: userId ? { id: userId } : { email: { in: [to, to.toLowerCase()] } },
        select: { locale: true },
      });
      return user?.locale ?? null;
    } catch (err: any) {
      this.logger.warn(`[EMAIL] Could not read the language of a recipient, using English: ${err?.message ?? err}`);
      return null;
    }
  }

  /** A mail that its own module renders: `render` gets the recipient's language. */
  async sendRendered(to: string, recipient: MailRecipient, render: (locale: string) => { subject: string; html: string }) {
    return this.send({ to, ...render(await this.languageFor(to, recipient)) });
  }

  async sendSignupVerifyEmail(to: string, otp: string, firstName?: string, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = signupVerifyEmailTemplate({ email: to, otp, firstName }, locale);
    return this.send({ to, subject: mailText(locale, 'account.signupCode').text('subject'), html });
  }

  /** `userId`: the account that asked; the code goes to its student address, which is not the account's own. */
  async sendStudentVerifyEmail(to: string, otp: string, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = signupVerifyEmailTemplate({ email: to, otp }, locale);
    return this.send({
      to,
      subject: mailText(locale, 'account.studentCode').text('subject'),
      html,
    });
  }

  async sendWelcome(to: string, displayName: string, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = welcomeTemplate({
      displayName,
      email: to,
      loginUrl: `${this.appUrl}/login`,
      dashboardUrl: `${this.appUrl}/dashboard`,
    }, locale);

    return this.send({
      to,
      subject: mailText(locale, 'account.welcome').text('subject', { name: displayName }),
      html,
    });
  }

  async sendSignInNotification(
    to: string,
    displayName: string,
    meta?: { ipAddress?: string; userAgent?: string },
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const html = signInTemplate({
      displayName,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      timestamp: mailDateTime(locale, new Date(), (d) => d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })),
      dashboardUrl: `${this.appUrl}/dashboard`,
    }, locale);

    return this.send({
      to,
      subject: mailText(locale, 'account.signIn').text('subject'),
      html,
    });
  }

  async sendTeamInvite(
    to: string,
    invitedDisplay: string,
    inviterDisplay: string,
    teamName: string,
    isNewUser = false,
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const acceptUrl = isNewUser
      ? `${this.appUrl}/signup?email=${encodeURIComponent(to)}`
      : `${this.appUrl}/dashboard/team`;

    // Names are chosen by users: escaped, so a name can never add markup or links to the mail.
    const html = inviteTemplate({
      invitedUsername: escapeHtml(invitedDisplay),
      inviterUsername: escapeHtml(inviterDisplay),
      teamName: escapeHtml(teamName),
      acceptUrl,
      dashboardUrl: `${this.appUrl}/dashboard/team`,
      isNewUser,
    }, locale);

    return this.send({
      to,
      subject: mailText(locale, 'team.invite').text('subject', { inviter: inviterDisplay, team: teamName }),
      html,
    });
  }

  async sendFeedbackNotification(
    to: string,
    data: {
      displayName: string;
      email: string;
      url: string;
      title: string;
      description?: string;
      type: string;
      createdAt: string;
      attachments?: { url: string; mimeType: string; kind: string }[];
    },
  ) {
    const html = feedbackTemplate(data);
    return this.send({
      to,
      subject: `[Feedback] ${data.title} — by ${data.displayName}`,
      html,
    });
  }

  async sendFeedbackUpdate(
    to: string,
    data: { feedbackId: string; title: string; change: FeedbackChange },
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const html = feedbackUpdateTemplate({
      title: data.title,
      lines: describeChange(data.change, locale),
      comment: data.change.comments?.join('\n\n'),
      link: `${this.appUrl}/dashboard/feedbacks#feedback-${data.feedbackId}`,
    }, locale);
    return this.send({ to, subject: mailText(locale, 'feedback.update').text('subject', { title: data.title }), html });
  }

  /**
   * Careers: a new application, to the hiring inbox. Every applicant value is escaped by the
   * template; the CV is never attached (it stays in the private bucket, read in the console).
   */
  async sendJobApplicationNotification(to: string, data: JobApplicationNotificationData) {
    return this.send({
      to,
      subject: `New application: ${oneLine(data.role)} (${data.reference})`,
      html: jobApplicationNotificationTemplate(data),
    });
  }

  /** Careers: the applicant's copy. The address is not written to the logs, only the reference. */
  async sendJobApplicationReceived(to: string, data: JobApplicationReceivedData, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    return this.send({
      to,
      subject: mailText(locale, 'careers.received').text('subject', { reference: data.reference }),
      html: jobApplicationReceivedTemplate(data, locale),
      logTo: `applicant ${data.reference}`,
    });
  }

  /**
   * Enterprise inquiry from the website, to the sales inbox. Every requester value is escaped
   * by the template. Resolves to null when the mail was not sent (the caller checks).
   */
  async sendEnterpriseInquiryNotification(to: string, data: EnterpriseInquiryNotificationData) {
    return this.send({
      to,
      subject: `Enterprise inquiry: ${oneLine(data.company)} (${data.reference})`,
      html: enterpriseInquiryNotificationTemplate(data),
    });
  }

  /** Enterprise inquiry: the requester's copy (reference only). The address stays out of the logs. */
  async sendEnterpriseInquiryReceived(to: string, data: EnterpriseInquiryReceivedData, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    return this.send({
      to,
      subject: mailText(locale, 'enterprise.received').text('subject', { reference: data.reference }),
      html: enterpriseInquiryReceivedTemplate(data, locale),
      logTo: `requester ${data.reference}`,
    });
  }

  async sendPasswordResetLink(
    to: string,
    displayName: string,
    resetToken: string,
    expiresInMinutes: number,
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const resetUrl = `${this.appUrl}/reset-password?token=${resetToken}`;
    const html = forgotPasswordTemplate({
      displayName,
      resetUrl,
      expiresInMinutes,
    }, locale);

    return this.send({
      to,
      subject: mailText(locale, 'account.passwordReset').text('subject'),
      html,
    });
  }

  /** "Download my data": the archive is ready. A link to the Account page, never an attachment. */
  async sendAccountExportReady(
    to: string,
    data: { displayName: string; exportId: string; expiresAt: Date },
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const html = accountExportReadyTemplate({
      displayName: escapeHtml(data.displayName),
      downloadUrl: `${this.appUrl}/dashboard/account?export=${encodeURIComponent(data.exportId)}#download-my-data`,
      expiresAt: mailDateTime(locale, data.expiresAt, (d) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`),
    }, locale);
    return this.send({ to, subject: mailText(locale, 'account.exportReady').text('subject'), html });
  }

  /** The one-time code that confirms an export request of an account that has no password. */
  async sendAccountExportCode(to: string, displayName: string, code: string, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = accountExportCodeTemplate({ displayName: escapeHtml(displayName), code: escapeHtml(code) }, locale);
    return this.send({ to, subject: mailText(locale, 'account.exportCode').text('subject'), html });
  }

  /**
   * "Forgot password" for an account that signs in with Google or GitHub (#311). It has no
   * password to reset, and nothing was sent at all, so the person waited for a mail that never
   * came. They now get one saying how they sign in.
   */
  async sendSocialAccountResetNotice(to: string, displayName: string, provider: 'google' | 'github', recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = socialAccountResetTemplate({
      displayName: escapeHtml(displayName),
      providerName: provider === 'github' ? 'GitHub' : 'Google',
      loginUrl: `${this.appUrl}/login`,
    }, locale);
    return this.send({ to, subject: mailText(locale, 'account.socialReset').text('subject'), html });
  }

  async sendImportedUserCredentials(
    to: string,
    username: string,
    tempPassword: string,
    projectName: string,
    resetToken?: string,
  ) {
    const setPasswordUrl = resetToken
      ? `${this.appUrl}/reset-password?token=${resetToken}`
      : `${this.appUrl}/forgot-password`;

    const html = passwordResetTemplate({
      username,
      tempPassword,
      projectName,
      loginUrl: `${this.appUrl}/login`,
      setPasswordUrl,
    });

    return this.send({
      to,
      subject: `Your ${projectName} account has been migrated to basefyio`,
      html,
    });
  }

  async sendProjectVerifyEmail(
    to: string,
    projectName: string,
    otp: string,
    verifyUrl: string,
  ) {
    const html = projectVerifyEmailTemplate({
      email: to,
      projectName,
      otp,
      verifyUrl,
    });

    return this.send({
      to,
      subject: `[${projectName}] Verify your email`,
      html,
    });
  }

  async sendProjectResetPassword(
    to: string,
    projectName: string,
    otp: string,
  ) {
    const html = projectResetPasswordTemplate({
      email: to,
      projectName,
      otp,
    });

    return this.send({
      to,
      subject: `[${projectName}] Reset your password`,
      html,
    });
  }

  /** Warns the owner that a quiet project is about to be deactivated. */
  async sendProjectSleepWarning(
    to: string,
    projectName: string,
    projectId: string,
    idleDays: number,
    daysLeft: number,
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const dashboardUrl = `${this.appUrl}/dashboard/projects/${projectId}`;
    const html = projectSleepWarningTemplate({ projectName, idleDays, daysLeft, dashboardUrl }, locale);
    return this.send({
      to,
      subject: mailText(locale, 'projects.sleepWarning').text('subject', { project: projectName, days: daysLeft }),
      html,
    });
  }

  /** The last notice before a project in the trash is deleted permanently (#262). */
  async sendProjectPurgeWarning(to: string, projectName: string, hoursLeft: number, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const trashUrl = `${this.appUrl}/dashboard/projects?view=trash`;
    const html = projectPurgeWarningTemplate({ projectName, hoursLeft, trashUrl }, locale);
    return this.send({
      to,
      subject: mailText(locale, 'projects.purge').text('subject', { project: projectName, hours: hoursLeft }),
      html,
    });
  }

  /** Tells the owner a quiet project has been deactivated, and how to activate it. */
  async sendProjectAsleep(to: string, projectName: string, projectId: string, idleDays: number, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const dashboardUrl = `${this.appUrl}/dashboard/projects/${projectId}`;
    const html = projectAsleepTemplate({ projectName, idleDays, dashboardUrl }, locale);
    return this.send({ to, subject: mailText(locale, 'projects.asleep').text('subject', { project: projectName }), html });
  }

  async sendProjectWelcome(to: string, projectName: string) {
    const html = projectWelcomeTemplate({ email: to, projectName });
    return this.send({ to, subject: `Welcome to ${projectName}!`, html });
  }

  async sendProjectInviteUser(to: string, projectName: string, inviteUrl: string) {
    const html = projectInviteUserTemplate({ email: to, projectName, inviteUrl });
    return this.send({ to, subject: `You've been invited to ${projectName}`, html });
  }

  async sendProjectMagicLink(to: string, projectName: string, magicLinkUrl: string, otp: string) {
    const html = projectMagicLinkTemplate({ email: to, projectName, magicLinkUrl, otp });
    return this.send({ to, subject: `Sign in to ${projectName}`, html });
  }

  async sendProjectChangeEmail(to: string, newEmail: string, projectName: string, otp: string, confirmUrl: string) {
    const html = projectChangeEmailTemplate({ email: to, newEmail, projectName, otp, confirmUrl });
    return this.send({ to, subject: `[${projectName}] Confirm your new email`, html });
  }

  async sendProjectReauth(to: string, projectName: string, otp: string) {
    const html = projectReauthTemplate({ email: to, projectName, otp });
    return this.send({ to, subject: `[${projectName}] Confirm your identity`, html });
  }

  /** Tells an organization owner that an enforced plan limit is at 80% or 100%. */
  async sendPlanUsageNotice(to: string, data: PlanUsageData, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const html = planUsageTemplate({ ...data, billingUrl: `${this.appUrl}/dashboard/billing` }, locale);
    const subject = mailText(locale, `billing.planUsage.${data.metric}`).text(`subject${data.threshold}`, { team: data.teamName });
    return this.send({ to, subject, html });
  }

  /** A renewal payment failed (each failed attempt); `actionRequired` when the bank wants the cardholder to confirm it. */
  async sendPaymentFailed(
    to: string,
    data: { teamName: string; planName: string; amount: string; actionRequired: boolean; freezeOn?: string },
    recipient: MailRecipient = {},
  ) {
    const locale = await this.languageFor(to, recipient);
    const billingUrl = `${this.appUrl}/dashboard/billing`;
    const html = paymentFailedTemplate({ ...data, billingUrl }, locale);
    const subject = mailText(locale, data.actionRequired ? 'billing.confirmPayment' : 'billing.paymentFailed').text('subject', {
      team: data.teamName,
    });
    return this.send({ to, subject, html });
  }

  /** The organization was frozen after its payment stayed unpaid through the grace period. */
  async sendAccountFrozen(to: string, data: { teamName: string; planName: string }, recipient: MailRecipient = {}) {
    const locale = await this.languageFor(to, recipient);
    const billingUrl = `${this.appUrl}/dashboard/billing`;
    const html = accountFrozenTemplate({ ...data, billingUrl }, locale);
    return this.send({ to, subject: mailText(locale, 'billing.frozen').text('subject', { team: data.teamName }), html });
  }

  /** Operator mail and the mail of a customer's own project: sent as given, never translated. */
  async sendRawHtml(to: string, subject: string, html: string) {
    return this.send({ to, subject, html });
  }

  /**
   * Product news mail: its own sender and extra headers (List-Unsubscribe).
   * Returns the provider message id, or null when the send did not happen.
   */
  async sendAnnouncement(params: {
    to: string;
    subject: string;
    html: string;
    from: string;
    headers: Record<string, string>;
  }): Promise<{ id: string | null } | null> {
    const result: any = await this.send(params);
    if (!result) return null;
    return { id: result?.data?.id ?? result?.messageId ?? null };
  }

  private async send(params: {
    to: string;
    subject: string;
    html: string;
    from?: string;
    headers?: Record<string, string>;
    /** What the log lines show instead of the recipient (an applicant's address stays out of the logs). */
    logTo?: string;
  }) {
    if (this.relay && this.relayRouter && (await this.relayRouter.shouldRelay(params.to))) {
      const sent = await this.sendRelay(params);
      if (sent) return sent;
      // The relay failed: try the primary route rather than lose the mail.
    }
    if (this.smtp) return this.sendSmtp(params);
    if (this.tsmartsend) return this.sendTsmartsend(params);
    if (!this.resend) {
      this.logger.warn(`[EMAIL] Skipped (no API key): "${params.subject}" → ${params.logTo ?? params.to}`);
      return null;
    }

    try {
      this.logger.debug(`[EMAIL] Attempting to send: "${params.subject}" → ${params.logTo ?? params.to} from ${params.from || this.fromEmail}`);

      const result = await this.resend.emails.send({
        from: params.from || this.fromEmail,
        to: params.to,
        replyTo: this.replyTo,
        subject: params.subject,
        html: params.html,
        // A plain-text part next to the HTML (#302): HTML-only mail scores as spam.
        text: htmlToText(params.html),
        ...(params.headers ? { headers: params.headers } : {}),
      });

      // The Resend SDK resolves (does NOT throw) on API errors — it returns
      // { data: null, error }. Without this check a rejected send (e.g. an
      // unverified "from" domain) was logged as a success with "ID: unknown",
      // hiding a fully-broken email pipeline. Treat result.error as a failure.
      if (result.error) {
        this.logger.error(
          `[EMAIL] ✗ Rejected by the mail provider: "${params.subject}" → ${params.logTo ?? params.to}\n` +
            `From: ${params.from || this.fromEmail}\n` +
            `Error: ${result.error.name || ''} — ${result.error.message || JSON.stringify(result.error)}`,
        );
        this.markFailing(`${result.error.name || ''} — ${result.error.message || 'rejected'}`);
        return null;
      }

      if (this.deliverability.state !== 'ok') {
        this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
        this.logger.log('[EMAIL] Delivery recovered');
      }
      this.metrics?.increment('email_sent');
      this.logger.log(`[EMAIL] ✓ Sent successfully: "${params.subject}" → ${params.logTo ?? params.to} (ID: ${result.data?.id || 'unknown'})`);
      return result;
    } catch (error: any) {
      this.logger.error(
        `[EMAIL] ✗ Failed to send: "${params.subject}" → ${params.logTo ?? params.to}\n` +
        `Error: ${error.message}\n` +
        `From: ${params.from || this.fromEmail}\n` +
        `Status: ${error.statusCode || 'unknown'}`,
        error.stack
      );
      this.metrics?.increment('email_send_failed');
      return null;
    }
  }

  private async sendTsmartsend(params: {
    to: string;
    subject: string;
    html: string;
    from?: string;
    headers?: Record<string, string>;
    /** What the log lines show instead of the recipient (an applicant's address stays out of the logs). */
    logTo?: string;
  }) {
    const from = params.from || this.fromEmail;
    try {
      const { id } = await sendViaTsmartsend({
        ...this.tsmartsend!,
        from,
        to: params.to,
        replyTo: this.replyTo,
        subject: params.subject,
        html: params.html,
        // A plain-text part next to the HTML (#302): HTML-only mail scores as spam.
        text: htmlToText(params.html),
        headers: params.headers ?? null,
      });
      if (this.deliverability.state !== 'ok') {
        this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
        this.logger.log('[EMAIL] Delivery recovered');
      }
      this.metrics?.increment('email_sent');
      this.logger.log(`[EMAIL] ✓ Sent via tsmartsend: "${params.subject}" → ${params.logTo ?? params.to} (ID: ${id || 'unknown'})`);
      // Same shape as the Resend SDK's answer, which callers read.
      return { data: { id: id ?? null }, error: null };
    } catch (error: any) {
      this.logger.error(
        `[EMAIL] ✗ tsmartsend refused: "${params.subject}" → ${params.logTo ?? params.to}\n` +
          `From: ${from}\n` +
          `Error: ${error?.message || error}`,
      );
      this.metrics?.increment('email_send_failed');
      // Only refusals that stop every mail condemn the path; a 422 for one
      // malformed recipient says nothing about the next send.
      if (
        error instanceof TsmartsendError &&
        (TSMARTSEND_KEY_IS_BAD.has(error.code) || error.code === 'invalid_from_address' || error.code === 'domain_not_verified')
      ) {
        this.markFailing(error.message);
      }
      return null;
    }
  }

  private async sendRelay(params: {
    to: string;
    subject: string;
    html: string;
    from?: string;
    headers?: Record<string, string>;
    /** What the log lines show instead of the recipient (an applicant's address stays out of the logs). */
    logTo?: string;
  }) {
    try {
      const info = await this.relay!.sendMail({
        from: this.relayFrom || params.from || this.fromEmail,
        to: params.to,
        replyTo: this.replyTo,
        subject: params.subject,
        html: params.html,
        text: htmlToText(params.html),
        ...(params.headers ? { headers: params.headers } : {}),
      });
      this.metrics?.increment('email_sent');
      this.logger.log(`[EMAIL] ✓ Sent via relay: "${params.subject}" → ${params.logTo ?? params.to} (${info?.messageId || 'no id'})`);
      return info;
    } catch (error: any) {
      this.logger.error(`[EMAIL] ✗ Relay refused: "${params.subject}" → ${params.logTo ?? params.to}: ${error?.code || ''} ${error?.message || error}`);
      this.metrics?.increment('email_send_failed');
      return null;
    }
  }

  private async sendSmtp(params: {
    to: string;
    subject: string;
    html: string;
    from?: string;
    headers?: Record<string, string>;
    /** What the log lines show instead of the recipient (an applicant's address stays out of the logs). */
    logTo?: string;
  }) {
    try {
      const info = await this.smtp!.sendMail({
        from: params.from || this.fromEmail,
        to: params.to,
        replyTo: this.replyTo,
        subject: params.subject,
        html: params.html,
        text: htmlToText(params.html),
        ...(params.headers ? { headers: params.headers } : {}),
      });
      if (this.deliverability.state !== 'ok') {
        this.deliverability = { state: 'ok', checkedAt: new Date().toISOString() };
        this.logger.log('[EMAIL] Delivery recovered');
      }
      this.metrics?.increment('email_sent');
      this.logger.log(`[EMAIL] ✓ Sent over SMTP: "${params.subject}" → ${params.logTo ?? params.to} (${info?.messageId || 'no id'})`);
      return info;
    } catch (error: any) {
      this.logger.error(
        `[EMAIL] ✗ SMTP refused: "${params.subject}" → ${params.logTo ?? params.to}\n` +
          `From: ${params.from || this.fromEmail}\n` +
          `Error: ${error?.code || ''} ${error?.message || error}`,
      );
      this.metrics?.increment('email_send_failed');
      if (error?.code === 'EAUTH' || error?.code === 'EENVELOPE') this.markFailing(`SMTP ${error.code}: ${error.message}`);
      return null;
    }
  }
}
