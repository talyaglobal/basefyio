import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

interface InviteData {
  invitedUsername: string;
  inviterUsername: string;
  teamName: string;
  acceptUrl: string;
  dashboardUrl: string;
  isNewUser?: boolean;
}

export function inviteTemplate(data: InviteData, locale = 'en'): string {
  const t = mailText(locale, 'team.invite');
  const variant = data.isNewUser ? 'newcomer' : 'member';
  const team = data.teamName;
  const inviter = data.inviterUsername;
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#129309;</div>
        </div>
        <h1 class="greeting">${t('title')}</h1>
        <p class="text">
          ${t('intro', { name: data.invitedUsername, inviter, team })}
        </p>

        <div style="background: linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%); border-radius: 12px; padding: 28px; margin: 24px 0; text-align: center;">
          <div style="font-size: 13px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600; margin-bottom: 8px;">
            ${t('organization')}
          </div>
          <div style="font-size: 24px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">
            ${escapeHtml(data.teamName)}
          </div>
          <div style="font-size: 14px; color: #64748b;">
            ${t('invitedBy', { inviter })}
          </div>
        </div>

        <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin: 32px auto;">
          <tr>
            <td align="center" bgcolor="#2563eb" style="border-radius: 10px;">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(data.acceptUrl)}" style="height:48px;v-text-anchor:middle;width:240px;" arcsize="21%" strokecolor="#2563eb" fillcolor="#2563eb">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:sans-serif;font-size:15px;font-weight:bold;">${t(`${variant}.accept`)}</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-->
              <a href="${escapeHtml(data.acceptUrl)}" target="_blank" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;">${t(`${variant}.accept`)}</a>
              <!--<![endif]-->
            </td>
          </tr>
        </table>

        <p class="text" style="text-align: center; font-size: 13px; color: #94a3b8;">
          ${t(`${variant}.link`, {
            link: (words) => `<a href="${escapeHtml(data.dashboardUrl)}" style="color: #2563eb; text-decoration: none; font-weight: 500;">${words}</a>`,
          })}
        </p>

        <div class="divider"></div>

        <div class="info-card">
          <div class="info-card-title">${t('next')}</div>
          <p style="font-size: 14px; color: #475569; line-height: 1.6; margin: 0;">
            ${t(`${variant}.next`, { team })}
          </p>
        </div>
      </div>`;

  return baseLayout(content, '', locale);
}
