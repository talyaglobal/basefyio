import { getLocale } from '@basefyio/i18n';
import { isBeta, RELEASE_LABEL } from '../../../common/utils/release-stage';
import { escapeHtml } from '../html-to-text';
import { langAttributes, lineBreakStyle, mirrorStyles } from '../i18n/mail-locale';
import { mailText } from '../i18n/mail-text';

/** The "beta" pill next to the mark while the product is in beta; nothing afterwards. */
function betaBadge(): string {
  if (!isBeta()) return '';
  return `<span class="beta" style="display: inline-block; vertical-align: middle; margin-left: 8px; background: rgba(59, 130, 246, 0.15); color: #1e40af; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 100px; letter-spacing: 0.4px;">${RELEASE_LABEL}</span>`;
}

/**
 * A button every mail client draws as a button (#311): a table cell with its own
 * colour, a VML shape for Outlook on Windows, and inline styles, since some clients
 * drop the <style> block that `.cta-button` lives in. `url` is plain, `label` is HTML.
 */
export function ctaButton(url: string, label: string): string {
  return `
      <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin: 32px auto;">
        <tr>
          <td align="center" bgcolor="#2563eb" style="border-radius: 10px;">
            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(url)}" style="height:48px;v-text-anchor:middle;width:260px;" arcsize="21%" strokecolor="#2563eb" fillcolor="#2563eb">
              <w:anchorlock/>
              <center style="color:#ffffff;font-family:sans-serif;font-size:15px;font-weight:bold;">${label}</center>
            </v:roundrect>
            <![endif]-->
            <!--[if !mso]><!-->
            <a href="${escapeHtml(url)}" target="_blank" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;">${label}</a>
            <!--<![endif]-->
          </td>
        </tr>
      </table>`;
}

/**
 * `footerExtra`: trusted HTML added under the copyright line (e.g. an unsubscribe link). `locale` is the
 * language `content` is written in; mails that exist in English only leave it out.
 */
export function baseLayout(content: string, footerExtra = '', locale = 'en'): string {
  const t = mailText(locale, 'common.layout');
  // The slogan stays out of the translated mails: its wording is one the glossary does not allow (`i18n-verify`).
  const tagline = locale === 'en'
    ? `        <div class="badge" style="display: inline-block; background: linear-gradient(135deg, #dbeafe 0%, #ede9fe 100%); color: #1e40af; font-size: 12px; font-weight: 600; padding: 4px 12px; border-radius: 100px; letter-spacing: 0.3px; margin-top: 12px;">Next-gen database</div>
`
    : '';
  // Some mail clients drop the attributes of <html>, so the outermost <div> repeats them.
  const html = `
<!DOCTYPE html>
<html${langAttributes(locale) || ' lang="en"'}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>basefyio</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');

    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background-color: #f8fafc;
      color: #1e293b;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }
    .wrapper {
      width: 100%;
      background-color: #f8fafc;
      padding: 40px 16px;
    }
    .container {
      max-width: 560px;
      margin: 0 auto;
      background-color: #ffffff;
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05), 0 1px 2px rgba(0, 0, 0, 0.03);
    }
    .header {
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
      padding: 32px 40px;
      text-align: center;
    }
    .logo {
      font-size: 28px;
      font-weight: 700;
      color: #0f172a;
      letter-spacing: -0.5px;
    }
    .logo-wrap {
      display: inline-block;
      padding: 10px 22px;
      border-radius: 999px;
      background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%);
      border: 1px solid #cbd5e1;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
      margin-bottom: 12px;
    }
    .logo-accent {
      color: #60a5fa;
    }
    .body {
      padding: 40px;
    }
    .greeting {
      font-size: 22px;
      font-weight: 600;
      color: #0f172a;
      margin-bottom: 16px;
      line-height: 1.3;
    }
    .text {
      font-size: 15px;
      color: #475569;
      line-height: 1.7;
      margin-bottom: 24px;
    }
    .cta-wrapper {
      text-align: center;
      margin: 32px 0;
    }
    .cta-button {
      display: inline-block;
      background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
      color: #ffffff !important;
      text-decoration: none;
      padding: 14px 36px;
      border-radius: 10px;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: 0.2px;
      transition: all 0.2s;
    }
    .info-card {
      background-color: #f1f5f9;
      border-radius: 12px;
      padding: 20px 24px;
      margin: 24px 0;
      border-left: 4px solid #2563eb;
    }
    .info-card-title {
      font-size: 13px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 8px;
    }
    .info-card-value {
      font-size: 15px;
      font-weight: 500;
      color: #0f172a;
    }
    .divider {
      height: 1px;
      background-color: #e2e8f0;
      margin: 32px 0;
    }
    .footer {
      padding: 24px 40px 32px;
      text-align: center;
      border-top: 1px solid #f1f5f9;
    }
    .footer-text {
      font-size: 13px;
      color: #94a3b8;
      line-height: 1.6;
    }
    .footer-link {
      color: #64748b;
      text-decoration: none;
    }
    .badge {
      display: inline-block;
      background: linear-gradient(135deg, #dbeafe 0%, #ede9fe 100%);
      color: #1e40af;
      font-size: 12px;
      font-weight: 600;
      padding: 4px 12px;
      border-radius: 100px;
      letter-spacing: 0.3px;
      margin-top: 12px;
    }
    .icon-circle {
      display: inline-block;
      width: 56px;
      height: 56px;
      border-radius: 50%;
      text-align: center;
      line-height: 56px;
      font-size: 24px;
      margin-bottom: 20px;
    }
    .icon-blue { background-color: #dbeafe; }
    .icon-green { background-color: #dcfce7; }
    .icon-purple { background-color: #ede9fe; }

    @media only screen and (max-width: 600px) {
      .wrapper { padding: 16px 8px; }
      .header { padding: 24px 20px; }
      .body { padding: 24px 20px; }
      .footer { padding: 20px; }
      .greeting { font-size: 20px; }
    }
  </style>
</head>
<body>
  <div class="wrapper"${langAttributes(locale)}${lineBreakStyle(locale)}>
    <div class="container">
      <div class="header" style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 32px 40px; text-align: center;">
        <div class="logo-wrap" style="display: inline-block; padding: 10px 22px; border-radius: 999px; background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%); border: 1px solid #cbd5e1; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7); margin-bottom: 12px;">
          <div class="logo" style="font-size: 28px; font-weight: 700; color: #0f172a; letter-spacing: -0.5px;">base<span class="logo-accent" style="color: #3b82f6;">fyio</span>${betaBadge()}</div>
        </div>
${tagline}      </div>
      ${content}
      <div class="footer">
        <p class="footer-text">
          ${t('rights', { year: String(new Date().getFullYear()) })}<br />
          <a href="https://basefyio.com" class="footer-link">basefyio.com</a>
        </p>${footerExtra}
      </div>
    </div>
  </div>
</body>
</html>`.trim();
  return getLocale(locale)?.dir === 'rtl' ? mirrorStyles(html) : html;
}
