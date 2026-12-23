import { baseLayout, ctaButton } from './base.template';

interface AccountExportReadyData {
  /** Already HTML-escaped. */
  displayName: string;
  /** Account page that holds the download; the file itself is never attached. */
  downloadUrl: string;
  /** Already formatted, e.g. "28 December 2026, 14:05 UTC". */
  expiresAt: string;
}

/** "Download my data": the archive the user asked for is ready. */
export function accountExportReadyTemplate(data: AccountExportReadyData): string {
  const content = `
    <div class="body">
      <h1 class="greeting">Your data export is ready</h1>
      <p class="text">
        Hi <strong>${data.displayName}</strong>, the copy of your basefyio account data you asked for is ready.
        Sign in and download it from your Account page.
      </p>

      ${ctaButton(data.downloadUrl, 'Download my data')}

      <p class="text">
        The download is available until <strong>${data.expiresAt}</strong>; the file is deleted after that.
        Project data is not part of this archive: download it with each project's export.
      </p>

      <div class="info-card">
        <div class="info-card-title">Did not ask for this?</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          Someone with your password asked for a copy of your account data. Change your password now and contact support.
        </p>
      </div>
    </div>`;

  return baseLayout(content);
}

/** The one-time code that confirms an export request of an account without a password. */
export function accountExportCodeTemplate(data: { displayName: string; code: string }): string {
  const content = `
    <div class="body">
      <h1 class="greeting">Confirm your data export</h1>
      <p class="text">
        Hi <strong>${data.displayName}</strong>, enter this code on your Account page to start the export of your basefyio account data:
      </p>
      <p style="font-size: 28px; font-weight: 700; letter-spacing: 6px; text-align: center; margin: 24px 0;">${data.code}</p>
      <p class="text">The code is valid for 10 minutes and can be used once.</p>

      <div class="info-card">
        <div class="info-card-title">Did not ask for this?</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          Someone signed in to your account asked for a copy of your data. Sign out of all devices from your Account page and contact support.
        </p>
      </div>
    </div>`;

  return baseLayout(content);
}
