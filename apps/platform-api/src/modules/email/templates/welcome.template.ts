import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

interface WelcomeData {
  displayName: string;
  email: string;
  loginUrl: string;
  dashboardUrl: string;
}

export function welcomeTemplate(data: WelcomeData, locale = 'en'): string {
  const t = mailText(locale, 'account.welcome');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-green">&#127881;</div>
        </div>
        <h1 class="greeting">${t('title', { name: data.displayName })}</h1>
        <p class="text">
          ${t('intro')}
        </p>

        <div class="info-card">
          <div class="info-card-title">${t('details')}</div>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 6px 0; font-size: 14px; color: #64748b;">${t('name')}</td>
              <td style="padding: 6px 0; font-size: 14px; font-weight: 500; color: #0f172a; text-align: right;">${escapeHtml(data.displayName)}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; font-size: 14px; color: #64748b;">${t('email')}</td>
              <td style="padding: 6px 0; font-size: 14px; font-weight: 500; color: #0f172a; text-align: right;">${escapeHtml(data.email)}</td>
            </tr>
          </table>
        </div>

        <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin: 32px auto;">
          <tr>
            <td align="center" bgcolor="#2563eb" style="border-radius: 10px;">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(data.dashboardUrl)}" style="height:48px;v-text-anchor:middle;width:240px;" arcsize="21%" strokecolor="#2563eb" fillcolor="#2563eb">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:sans-serif;font-size:15px;font-weight:bold;">${t('open')}</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-->
              <a href="${escapeHtml(data.dashboardUrl)}" target="_blank" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;">${t('open')}</a>
              <!--<![endif]-->
            </td>
          </tr>
        </table>

        <div class="divider"></div>

        <p class="text" style="font-size: 14px; margin-bottom: 16px;">
          <strong>${t('next')}</strong>
        </p>
        <table style="width: 100%; border-collapse: collapse;">
          <tr>
            <td style="padding: 10px 0; vertical-align: top; width: 32px;">
              <span style="display: inline-block; width: 24px; height: 24px; background: #dbeafe; border-radius: 6px; text-align: center; line-height: 24px; font-size: 12px;">1</span>
            </td>
            <td style="padding: 10px 0; padding-left: 12px;">
              <span style="font-size: 14px; font-weight: 500; color: #0f172a;">${t('createProject.title')}</span><br />
              <span style="font-size: 13px; color: #64748b;">${t('createProject.text')}</span>
            </td>
          </tr>
          <tr>
            <td style="padding: 10px 0; vertical-align: top; width: 32px;">
              <span style="display: inline-block; width: 24px; height: 24px; background: #dbeafe; border-radius: 6px; text-align: center; line-height: 24px; font-size: 12px;">2</span>
            </td>
            <td style="padding: 10px 0; padding-left: 12px;">
              <span style="font-size: 14px; font-weight: 500; color: #0f172a;">${t('inviteTeam.title')}</span><br />
              <span style="font-size: 13px; color: #64748b;">${t('inviteTeam.text')}</span>
            </td>
          </tr>
          <tr>
            <td style="padding: 10px 0; vertical-align: top; width: 32px;">
              <span style="display: inline-block; width: 24px; height: 24px; background: #dbeafe; border-radius: 6px; text-align: center; line-height: 24px; font-size: 12px;">3</span>
            </td>
            <td style="padding: 10px 0; padding-left: 12px;">
              <span style="font-size: 14px; font-weight: 500; color: #0f172a;">${t('connectApp.title')}</span><br />
              <span style="font-size: 13px; color: #64748b;">${t('connectApp.text')}</span>
            </td>
          </tr>
        </table>
      </div>`;

  return baseLayout(content, '', locale);
}
