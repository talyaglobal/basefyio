import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import * as nodemailer from 'nodemailer';
import { smtpTransportOptions } from './smtp-options';
import { MetricsService } from '../health/metrics.service';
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
import { planUsageTemplate } from './templates/plan-usage.template';
import { hoursText, projectPurgeWarningTemplate } from './templates/project-trash.template';
import { socialAccountResetTemplate } from './templates/social-account-reset.template';
import { escapeHtml, htmlToText } from './html-to-text';

@Injectable()
export class EmailService implements OnModuleInit {
  /** Provider errors that mean the key is unusable, as opposed to limited. */
  private static readonly KEY_IS_BAD = new Set(['invalid_api_key', 'missing_api_key']);

  private readonly logger = new Logger(EmailService.name);
  private resend: Resend | null = null;
  /** Set when MAIL_TRANSPORT=smtp: platform mail goes to this server instead of the HTTP API. */
  private smtp: nodemailer.Transporter | null = null;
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
      if (apiKey) {
        this.resend = new Resend(apiKey);
      } else {
        this.deliverability = { state: 'not-configured' };
        this.logger.warn('No mail provider API key is set — emails will not be sent');
      }
    }
    this.fromEmail = this.config.get<string>('mail.from') || this.config.get<string>('resend.fromEmail')!;
    this.replyTo = this.config.get<string>('resend.replyTo')!;
    this.appUrl = this.config.get<string>('appUrl')!;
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

  async sendSignupVerifyEmail(to: string, otp: string, firstName?: string) {
    const html = signupVerifyEmailTemplate({ email: to, otp, firstName });
    return this.send({ to, subject: 'Verify your email to join basefyio', html });
  }

  async sendStudentVerifyEmail(to: string, otp: string) {
    const html = signupVerifyEmailTemplate({ email: to, otp });
    return this.send({
      to,
      subject: 'Your basefyio student verification code',
      html,
    });
  }

  async sendWelcome(to: string, displayName: string) {
    const html = welcomeTemplate({
      displayName,
      email: to,
      loginUrl: `${this.appUrl}/login`,
      dashboardUrl: `${this.appUrl}/dashboard`,
    });

    return this.send({
      to,
      subject: `Welcome to basefyio, ${displayName}! 🚀`,
      html,
    });
  }

  async sendSignInNotification(
    to: string,
    displayName: string,
    meta?: { ipAddress?: string; userAgent?: string },
  ) {
    const html = signInTemplate({
      displayName,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      timestamp: new Date().toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
      dashboardUrl: `${this.appUrl}/dashboard`,
    });

    return this.send({
      to,
      subject: 'New sign-in to your basefyio account',
      html,
    });
  }

  async sendTeamInvite(
    to: string,
    invitedDisplay: string,
    inviterDisplay: string,
    teamName: string,
    isNewUser = false,
  ) {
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
    });

    return this.send({
      to,
      subject: `${inviterDisplay} invited you to join ${teamName} on basefyio`,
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
    data: { feedbackId: string; title: string; lines: string[]; comment?: string },
  ) {
    const html = feedbackUpdateTemplate({
      title: data.title,
      lines: data.lines,
      comment: data.comment,
      link: `${this.appUrl}/dashboard/feedbacks#feedback-${data.feedbackId}`,
    });
    return this.send({ to, subject: `Update on your feedback: ${data.title}`, html });
  }

  async sendPasswordResetLink(
    to: string,
    displayName: string,
    resetToken: string,
    expiresInMinutes: number,
  ) {
    const resetUrl = `${this.appUrl}/reset-password?token=${resetToken}`;
    const html = forgotPasswordTemplate({
      displayName,
      resetUrl,
      expiresInMinutes,
    });

    return this.send({
      to,
      subject: 'Reset your basefyio password',
      html,
    });
  }

  /**
   * "Forgot password" for an account that signs in with Google or GitHub (#311). It has no
   * password to reset, and nothing was sent at all, so the person waited for a mail that never
   * came. They now get one saying how they sign in.
   */
  async sendSocialAccountResetNotice(to: string, displayName: string, provider: 'google' | 'github') {
    const html = socialAccountResetTemplate({
      displayName: escapeHtml(displayName),
      providerName: provider === 'github' ? 'GitHub' : 'Google',
      loginUrl: `${this.appUrl}/login`,
    });
    return this.send({ to, subject: 'How you sign in to basefyio', html });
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
  ) {
    const dashboardUrl = `${this.appUrl}/dashboard/projects/${projectId}`;
    const html = projectSleepWarningTemplate({ projectName, idleDays, daysLeft, dashboardUrl });
    return this.send({
      to,
      subject: `${projectName} will be deactivated in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      html,
    });
  }

  /** The last notice before a project in the trash is deleted permanently (#262). */
  async sendProjectPurgeWarning(to: string, projectName: string, hoursLeft: number) {
    const trashUrl = `${this.appUrl}/dashboard/projects?view=trash`;
    const html = projectPurgeWarningTemplate({ projectName, hoursLeft, trashUrl });
    return this.send({
      to,
      subject: `${projectName} will be deleted permanently in about ${hoursText(hoursLeft)}`,
      html,
    });
  }

  /** Tells the owner a quiet project has been deactivated, and how to activate it. */
  async sendProjectAsleep(to: string, projectName: string, projectId: string, idleDays: number) {
    const dashboardUrl = `${this.appUrl}/dashboard/projects/${projectId}`;
    const html = projectAsleepTemplate({ projectName, idleDays, dashboardUrl });
    return this.send({ to, subject: `${projectName} has been deactivated — activate it any time`, html });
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
  async sendPlanUsageNotice(
    to: string,
    data: { teamName: string; planName: string; label: string; current: string; limit: string; threshold: 80 | 100; consequence: string },
  ) {
    const billingUrl = `${this.appUrl}/dashboard/billing`;
    const html = planUsageTemplate({ ...data, billingUrl });
    const subject =
      data.threshold >= 100
        ? `${data.teamName} has reached its ${data.label.toLowerCase()} limit`
        : `${data.teamName} has used 80% of its ${data.label.toLowerCase()} limit`;
    return this.send({ to, subject, html });
  }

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
  }) {
    if (this.smtp) return this.sendSmtp(params);
    if (!this.resend) {
      this.logger.warn(`[EMAIL] Skipped (no API key): "${params.subject}" → ${params.to}`);
      return null;
    }

    try {
      this.logger.debug(`[EMAIL] Attempting to send: "${params.subject}" → ${params.to} from ${params.from || this.fromEmail}`);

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
          `[EMAIL] ✗ Rejected by the mail provider: "${params.subject}" → ${params.to}\n` +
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
      this.logger.log(`[EMAIL] ✓ Sent successfully: "${params.subject}" → ${params.to} (ID: ${result.data?.id || 'unknown'})`);
      return result;
    } catch (error: any) {
      this.logger.error(
        `[EMAIL] ✗ Failed to send: "${params.subject}" → ${params.to}\n` +
        `Error: ${error.message}\n` +
        `From: ${params.from || this.fromEmail}\n` +
        `Status: ${error.statusCode || 'unknown'}`,
        error.stack
      );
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
      this.logger.log(`[EMAIL] ✓ Sent over SMTP: "${params.subject}" → ${params.to} (${info?.messageId || 'no id'})`);
      return info;
    } catch (error: any) {
      this.logger.error(
        `[EMAIL] ✗ SMTP refused: "${params.subject}" → ${params.to}\n` +
          `From: ${params.from || this.fromEmail}\n` +
          `Error: ${error?.code || ''} ${error?.message || error}`,
      );
      this.metrics?.increment('email_send_failed');
      if (error?.code === 'EAUTH' || error?.code === 'EENVELOPE') this.markFailing(`SMTP ${error.code}: ${error.message}`);
      return null;
    }
  }
}
