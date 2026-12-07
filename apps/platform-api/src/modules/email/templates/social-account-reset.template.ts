import { baseLayout } from './base.template';

interface SocialAccountResetData {
  /** Already HTML-escaped. */
  displayName: string;
  providerName: 'Google' | 'GitHub';
  loginUrl: string;
}

/** Answer to "forgot password" for an account that signs in with Google or GitHub (#311). */
export function socialAccountResetTemplate(data: SocialAccountResetData): string {
  const content = `
    <div class="body">
      <h1 class="greeting">Your account signs in with ${data.providerName}</h1>
      <p class="text">
        Hi <strong>${data.displayName}</strong>, we received a request to reset the password of your basefyio account.
        Your account was created with ${data.providerName} and has no basefyio password, so there is nothing to reset:
        sign in with the "Continue with ${data.providerName}" button instead.
      </p>

      <div class="cta-wrapper">
        <a href="${data.loginUrl}" class="cta-button">Sign in with ${data.providerName}</a>
      </div>

      <div class="info-card">
        <div class="info-card-title">Did not ask for this?</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          You can safely ignore this email; nothing on your account has changed.
        </p>
      </div>
    </div>`;

  return baseLayout(content);
}
