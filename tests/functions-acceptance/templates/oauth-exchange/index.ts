// OAuth code exchange for a mobile or web app. The app runs the sign-in at the provider with PKCE and its own
// redirect (an app link or a page of your site), receives the authorization code, and sends it here. This function
// adds the client secret, which must never ship inside an app, and exchanges the code at the provider.
// Deploy:   basefyio functions deploy oauth-exchange --auth user
// Secrets:  OAUTH_TOKEN_URL       the provider's token endpoint
//           OAUTH_CLIENT_ID       OAUTH_CLIENT_SECRET    from the provider's app settings
// Body:     { "code": "...", "redirectUri": "<the redirect the app used>", "codeVerifier": "<PKCE verifier>" }
// Answers:  { "accessToken", "expiresIn", "scope" }; the refresh token stays on the server (see keepRefreshToken).
async function keepRefreshToken(refreshToken: string | undefined): Promise<void> {
  // Store it for the signed-in caller, for example in a table written with BASEFYIO_SERVICE_ROLE_KEY.
  // Never log it and never send it to the app.
  if (refreshToken) console.log('refresh token received');
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    if (!env.OAUTH_TOKEN_URL || !env.OAUTH_CLIENT_ID || !env.OAUTH_CLIENT_SECRET) return Response.json({ error: 'not_configured' }, { status: 500 });
    const { code, redirectUri, codeVerifier } = await req.json().catch(() => ({}));
    if (typeof code !== 'string' || !code || typeof redirectUri !== 'string' || !redirectUri) {
      return Response.json({ error: 'code_and_redirect_uri_required' }, { status: 400 });
    }

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: env.OAUTH_CLIENT_ID,
      client_secret: env.OAUTH_CLIENT_SECRET,
    });
    if (typeof codeVerifier === 'string' && codeVerifier) form.set('code_verifier', codeVerifier);
    const res = await fetch(env.OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || typeof json.access_token !== 'string') {
      // The provider's own error code (invalid_grant and so on) helps the app decide whether to start over.
      return Response.json({ error: 'exchange_failed', status: res.status, detail: typeof json.error === 'string' ? json.error : null }, { status: 502 });
    }
    await keepRefreshToken(json.refresh_token);
    return Response.json({ accessToken: json.access_token, expiresIn: json.expires_in ?? null, scope: json.scope ?? null });
  },
};
