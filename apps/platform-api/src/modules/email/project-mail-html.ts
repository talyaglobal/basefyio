import { projectChangeEmailTemplate } from './templates/project-change-email.template';
import { projectInviteUserTemplate } from './templates/project-invite-user.template';
import { projectMagicLinkTemplate } from './templates/project-magic-link.template';
import { projectReauthTemplate } from './templates/project-reauth.template';
import { projectResetPasswordTemplate } from './templates/project-reset-password.template';
import { projectVerifyEmailTemplate } from './templates/project-verify-email.template';
import { projectWelcomeTemplate } from './templates/project-welcome.template';

export type ProjectMailType = 'verify' | 'reset' | 'welcome' | 'invite' | 'magic_link' | 'change_email' | 'reauth';

/**
 * The default body of a project's sign-in mails: the same mail whether basefyio sends it or the
 * project's own provider does, for a project without a template of its own.
 */
export function projectMailHtml(type: ProjectMailType, to: string, projectName: string, vars: Record<string, string>): string {
  const otp = vars.otp ?? '';
  switch (type) {
    case 'verify':
      return projectVerifyEmailTemplate({ email: to, projectName, otp, verifyUrl: vars.verify_url ?? '' });
    case 'reset':
      return projectResetPasswordTemplate({ email: to, projectName, otp });
    case 'welcome':
      return projectWelcomeTemplate({ email: to, projectName });
    case 'invite':
      return projectInviteUserTemplate({ email: to, projectName, inviteUrl: vars.invite_url ?? '' });
    case 'magic_link':
      return projectMagicLinkTemplate({ email: to, projectName, magicLinkUrl: vars.magic_link_url ?? '', otp });
    case 'change_email':
      return projectChangeEmailTemplate({ email: to, newEmail: vars.new_email ?? to, projectName, otp, confirmUrl: vars.confirm_url ?? '' });
    case 'reauth':
      return projectReauthTemplate({ email: to, projectName, otp });
  }
}
