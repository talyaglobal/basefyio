import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getAppPortalUrl } from "@/lib/site-url";
import { docsPath } from "@/lib/public-hosts";

const pageDescription =
  "Add authentication to your app with basefyio: email & password, email verification, password reset, magic links, and social login (Google, GitHub) — via the SDK or REST API.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/auth", {
    title: "Authentication",
    description: pageDescription,
    openGraph: {
      title: "Authentication | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function AuthDocs() {
  const appUrl = getAppPortalUrl();

  return (
    <div>
      <h1>Authentication</h1>
      <p>
        Every basefyio project ships with its own authentication service — a
        dedicated, isolated user directory for <strong>your app&apos;s end users</strong>.
        These are <em>not</em> the same as your basefyio dashboard account: your
        customers sign up and sign in to <em>your</em> application, and basefyio
        issues them JSON Web Tokens (JWTs) you can use to protect data with{" "}
        <a href={docsPath("/docs/security")}>Row-Level Security</a>.
      </p>
      <p>
        You get email &amp; password, email verification, password reset, magic
        links, social login (Google, GitHub) and passkeys out of the box — from the SDK or
        the REST API.
      </p>

      {/* ── Setup ──────────────────────────────────────── */}
      <h2>Setup</h2>
      <p>
        Install the SDK and create a client with your project ID and{" "}
        <strong>anon key</strong> (found under <strong>Overview → API Keys</strong>{" "}
        in the <a href={appUrl}>dashboard</a>). The anon key is safe to ship in a
        browser; data access is still governed by your RLS policies.
      </p>
      <pre><code>{`npm install basefyio-js`}</code></pre>
      <pre><code>{`import { createClient } from 'basefyio-js'

const bf = createClient({
  projectId: 'your-project-id',
  apiKey: 'your-anon-key',
})`}</code></pre>
      <p>All auth methods live under <code>bf.auth</code>.</p>

      {/* ── Email & password ───────────────────────────── */}
      <h2>Email &amp; password</h2>
      <p>Sign a new user up, then sign them in. The SDK stores the session and refreshes it automatically.</p>
      <pre><code>{`// Sign up
const { data, error } = await bf.auth.signUp({
  email: 'jane@example.com',
  password: 'a-strong-password',
  firstName: 'Jane',   // optional
  lastName: 'Doe',     // optional
})

// Sign in
const { data, error } = await bf.auth.signIn({
  email: 'jane@example.com',
  password: 'a-strong-password',
})

// The signed-in user
const { data: user } = await bf.auth.getUser()

// Sign out: ends the session on the server and clears it locally (basefyio-js 2.5.0)
await bf.auth.signOut()
// Sign out every other device, or every session
await bf.auth.signOut({ scope: 'others' })
await bf.auth.signOut({ scope: 'global' })`}</code></pre>
      <p>
        Every method returns <code>{`{ data, error }`}</code> — check{" "}
        <code>error</code> before using <code>data</code>. One account per email is
        enforced per project, so a duplicate <code>signUp</code> returns an error.
      </p>

      {/* ── Sessions ───────────────────────────────────── */}
      <h2>Sessions &amp; tokens</h2>
      <p>
        After sign-in the SDK keeps the session in memory and refreshes the access
        token before it expires. Read it any time, attach a token to your own
        backend calls, or react to auth changes:
      </p>
      <p>
        <strong>Single-use refresh tokens.</strong> Under Auth &gt; Policies you can make each refresh token
        work once: a token that was already used is refused, so a stolen one stops working after the next
        refresh. It is off by default. With it on, refresh from one place at a time; basefyio-js 2.4.0 and later
        share one refresh between calls made at the same moment, and keep the session on a network error.
      </p>
      <pre><code>{`const session = bf.auth.getSession()
const token = bf.auth.getAccessToken()   // send as: Authorization: Bearer <token>

// React to sign-in / sign-out / token refresh
const { unsubscribe } = bf.auth.onAuthStateChange((event, session) => {
  // event: 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'EMAIL_VERIFIED' | ...
})`}</code></pre>

      {/* ── Email verification ─────────────────────────── */}
      <h2>Email verification</h2>
      <p>
        If <strong>Require email verification</strong> is on (project →{" "}
        <strong>Auth → Settings</strong>), new users receive a code by email.
        Confirm it with the OTP they enter:
      </p>
      <pre><code>{`const { data } = await bf.auth.signUp({ email: 'ada@example.com', password: 'a-strong-password' })
// data.verificationRequired === true; data.accessToken is absent when the project
// holds sign-in until the address is confirmed - no session starts then.

const { error } = await bf.auth.verifyEmail('482917', { email: 'ada@example.com' })

// The code expired or never arrived: mail a new one (same answer for any address)
await bf.auth.resendVerification('ada@example.com')`}</code></pre>
      <p>
        <code>resendVerification</code> answers the same whether or not the address has an
        account, so it cannot be used to find out who signed up. After three requests for one
        address in an hour it answers 429.
      </p>

      {/* ── Password reset ─────────────────────────────── */}
      <h2 id="password-reset">Password reset</h2>
      <p>Send a reset code to the user&apos;s email, then set a new password with that code:</p>
      <pre><code>{`// 1. Email the user a reset code
await bf.auth.forgotPassword('jane@example.com')

// 2. User enters the code; set the new password
await bf.auth.resetPassword('482917', 'a-new-strong-password', { email: 'jane@example.com' })`}</code></pre>
      <p>
        Pass the address the code was sent to (basefyio-js 2.6.0). The code then works only for
        that account, and after five wrong codes the user has to request a new one.
      </p>

      {/* ── Magic links ────────────────────────────────── */}
      <h2>Magic links (passwordless)</h2>
      <p>Email a one-time sign-in code, then exchange it for a session:</p>
      <pre><code>{`await bf.auth.sendMagicLink('jane@example.com')
const { data } = await bf.auth.verifyMagicLink('482917', { email: 'jane@example.com' })`}</code></pre>

      {/* ── Social login ───────────────────────────────── */}
      <h2>Social login (Google &amp; GitHub)</h2>
      <p>
        Once a provider is enabled for your project (see below),
        start the flow with <code>signInWithProvider</code>. The browser is
        redirected to the provider and back to your app:
      </p>
      <pre><code>{`// Kicks off the redirect to Google / GitHub
await bf.auth.signInWithProvider('google', {
  redirectTo: '/dashboard',   // a path in YOUR app
})

// On the page the user lands back on, finish the flow:
const tokens = bf.auth.handleProviderCallback()  // reads the URL, stores the session
if (!tokens) {
  const failed = bf.auth.providerCallbackError()  // { error: 'access_denied' | 'missing_profile' | ... }
}`}</code></pre>
      <p>
        Options: <code>prompt</code> (<code>login</code> to sign in again,{" "}
        <code>select_account</code> for the account chooser, <code>consent</code>, or{" "}
        <code>none</code>: no page, <code>login_required</code> when there is no session) and{" "}
        <code>state</code>, your own value (up to 512 of <code>A-Z a-z 0-9 - . _ ~</code>),
        returned in the callback. The query string of <code>redirectTo</code> is kept.
      </p>
      <pre><code>{`await bf.auth.signInWithProvider('github', {
  redirectTo: 'https://app.example.com/auth/callback?next=/billing',
  prompt: 'select_account',
  state: csrfToken,
})`}</code></pre>
      <p>
        Your users never see an identity-server page: first and last name are optional and
        filled from the provider when it has them. When a sign-in cannot finish, the browser
        still comes back to <code>redirectTo</code>, with an error code instead of tokens.
        Google and GitHub addresses count as verified (<code>email_verified: true</code>);
        turn that off per provider in the Providers panel (&quot;Trust the e-mail address&quot;).
      </p>
      <h3>Signing out of the browser session</h3>
      <p>
        After a social sign-in the browser also holds a sign-in session. Pass{" "}
        <code>redirectTo</code> (a registered redirect URL) to end it as well; no confirmation
        page is shown:
      </p>
      <pre><code>{`await bf.auth.signOut({ redirectTo: 'https://app.example.com/' })`}</code></pre>

      <h3>Enabling a provider</h3>
      <p>
        In the <a href={appUrl}>dashboard</a> open your project →{" "}
        <strong>Auth → Providers</strong>, pick Google or GitHub, paste the{" "}
        <strong>Client ID</strong> and <strong>Client Secret</strong> from the
        provider&apos;s developer console, and enable it.
      </p>
      <div
        style={{
          borderLeft: "3px solid #f59e0b",
          background: "rgba(245, 158, 11, 0.08)",
          padding: "0.75rem 1rem",
          borderRadius: "0.375rem",
          margin: "1rem 0",
        }}
      >
        <p style={{ margin: 0 }}>
          <strong>Important — the redirect URI.</strong> In your Google Cloud
          Console / GitHub OAuth app, the <strong>Authorized redirect URI</strong>{" "}
          must be the exact URL shown in the Providers panel. basefyio brokers the
          login through its auth service, so that URL looks like:
        </p>
        <pre style={{ marginBottom: 0 }}><code>{`https://auth.basefyio.com/realms/<your-realm>/broker/google/endpoint`}</code></pre>
        <p style={{ marginBottom: 0 }}>
          Copy it straight from the Providers panel (there&apos;s a copy button) —
          a mismatch here is the #1 reason social login fails with{" "}
          <code>redirect_uri_mismatch</code>.
        </p>
      </div>

      {/* ── Passkeys ───────────────────────────────────── */}
      <h2 id="passkeys">Passkeys (WebAuthn)</h2>
      <p>
        Passkeys let your users sign in with a fingerprint, face or device PIN instead of a password.
        They are <strong>off by default</strong>. Turn them on per project under{" "}
        <strong>Auth → Settings → Passkeys</strong> (or <code>passkeyEnabled: true</code> in{" "}
        <code>PUT /api/projects/&#123;id&#125;/auth/config</code>). Passkeys are created and used on the
        project&apos;s <strong>hosted login page</strong>, the same page social sign-in passes through,
        so the browser always leaves your app for a moment and comes back to <code>redirectTo</code>.
      </p>
      <pre><code>{`// Sign in: sends the browser to the hosted page, which opens on the passkey prompt
await bf.auth.signInWithPasskey({ redirectTo: '/dashboard' })
// On the page the user lands back on, finish exactly like social sign-in:
const tokens = bf.auth.handleProviderCallback()

// A signed-in user adds a passkey (signs in once more on the hosted page, then creates it)
await bf.auth.registerPasskey({ redirectTo: '/settings' })

// List and remove the signed-in user's passkeys
const { data: passkeys } = await bf.auth.listPasskeys()   // [{ id, label, createdAt }]
await bf.auth.removePasskey(passkeys[0].id)`}</code></pre>
      <p>
        While passkeys are off, <code>signInWithPasskey</code> and <code>registerPasskey</code> fail
        with <code>400</code>. A passkey is bound to the hostname of the hosted login page, not to your
        app&apos;s domain, so it cannot be used from a sign-in form on your own domain. Passkeys are
        not available through the password routes, and the Go, Dart and Swift clients do not include
        them yet.
      </p>

      {/* ── Bot protection ─────────────────────────────── */}
      <h2 id="captcha">Bot protection (CAPTCHA)</h2>
      <p>
        Each project can require a CAPTCHA from its own end users, using{" "}
        <strong>Cloudflare Turnstile</strong> or <strong>hCaptcha</strong>. It is{" "}
        <strong>off by default</strong> and uses your own provider account.
      </p>
      <ol>
        <li>Create a widget at the provider and note its <strong>site key</strong> and <strong>secret key</strong>.</li>
        <li>Open the project → <strong>Auth → Settings → Bot protection</strong>, switch on <strong>Require a CAPTCHA</strong>, pick the provider and save both keys. The secret key is stored encrypted and is never shown again; removing it turns the protection off.</li>
        <li>Render the provider&apos;s widget in your app with the site key and send the token it returns with each request.</li>
      </ol>
      <pre><code>{`// token comes from the Turnstile / hCaptcha widget; it is single-use
await bf.auth.signUp({ email, password, captchaToken: token })
await bf.auth.signIn({ email, password, captchaToken: token })
await bf.auth.forgotPassword(email, { captchaToken: token })
await bf.auth.sendMagicLink(email, { captchaToken: token })
await bf.auth.resendVerification(email, { captchaToken: token })`}</code></pre>
      <p>
        On the REST API the token goes in the JSON body as <code>captchaToken</code> for{" "}
        <code>signup</code>, <code>signin</code>, <code>signin/anonymous</code>,{" "}
        <code>magic-link</code>, <code>forgot-password</code> and <code>verify-email/resend</code>. A
        missing, rejected or expired token answers <code>400</code> with{" "}
        <code>code: &quot;captcha_failed&quot;</code>. If the provider cannot be reached within five
        seconds the request is refused as well, so the check cannot be skipped by waiting for an outage.
      </p>

      {/* ── Verify tokens elsewhere ────────────────────── */}
      <h2 id="jwks">Verify tokens in another service</h2>
      <p>
        Access tokens are JWTs signed by your project&apos;s own auth realm with <strong>RS256</strong>.
        Any service can check them without calling basefyio, using the project&apos;s public signing keys:
      </p>
      <pre><code>{`# Signing keys (public parts only), cached for 10 minutes. Needs the anon key.
curl "https://api.basefyio.com/api/auth/v1/.well-known/jwks.json" \\
  -H "apikey: YOUR_ANON_KEY"

# The realm's own OpenID Connect discovery document (issuer, jwks_uri, algorithms)
https://auth.basefyio.com/realms/<your-realm>/.well-known/openid-configuration`}</code></pre>
      <p>
        The realm name is the one in the redirect URI shown under <strong>Auth → Providers</strong>. Check
        the signature against the key whose <code>kid</code> matches the token header, require{" "}
        <code>RS256</code>, check that <code>iss</code> equals the realm URL and that the token has not
        expired. The key set changes when keys are rotated, so refetch it when you meet an unknown{" "}
        <code>kid</code> instead of pinning it forever.
      </p>
      <pre><code>{`import { createRemoteJWKSet, jwtVerify } from 'jose'

const jwks = createRemoteJWKSet(
  new URL('https://auth.basefyio.com/realms/<your-realm>/protocol/openid-connect/certs'),
)
const { payload } = await jwtVerify(token, jwks, {
  issuer: 'https://auth.basefyio.com/realms/<your-realm>',
  algorithms: ['RS256'],
})
// payload.sub is the user id; payload.role is 'authenticated'`}</code></pre>

      {/* ── Managing users ─────────────────────────────── */}
      <h2>Managing users from the dashboard</h2>
      <p>
        Project → <strong>Auth → Users</strong> lists everyone who has signed up.
        You can add a user manually (<strong>Add User</strong>), reset a password,
        edit their profile, or remove them. Adding a user with an email that
        already exists is rejected.
      </p>

      {/* ── Imported users ─────────────────────────────── */}
      <h2 id="imported-users">Users imported from Supabase</h2>
      <p>
        When a project is imported from Supabase, its users come along with the
        same user ids they had there. Rows that reference{" "}
        <code>auth.users</code> and policies that compare against{" "}
        <code>auth.uid()</code> keep matching the same people, so a signed-in user
        sees exactly the data they saw before.
      </p>
      <p>
        Give the import your Supabase <strong>database password</strong>{" "}
        (Supabase → Settings → Database) and passwords come along too: users
        sign in with the email and password they already use, with no reset and
        no email from you. The first successful <code>bf.auth.signIn</code> checks
        the password against the one stored at Supabase and keeps it from then on.
        Without the database password, accounts and ids still arrive, but each
        user has to reset their password before signing in.
      </p>
      <ul>
        <li>
          Email confirmation, bans and sign-up dates carry over. Users without an
          email address (phone-only or anonymous) are not imported.
        </li>
        <li>
          A user who signed in with Google or another provider at Supabase signs
          in the same way here once the provider is enabled for the project.
        </li>
        <li>
          If the project&apos;s password rules are stricter than Supabase&apos;s,
          a user whose old password falls short gets the error code{" "}
          <code>password_reset_required</code> and can choose a new one through
          the <a href="#password-reset">password reset</a> flow.
        </li>
        <li>
          A sync run later adds users created at Supabase since the import and
          brings over passwords that changed there, for users who have not signed
          in here yet.
        </li>
      </ul>

      {/* ── REST API ───────────────────────────────────── */}
      <h2>REST API</h2>
      <p>
        Not using JavaScript? Every method maps to a REST endpoint under{" "}
        <code>/api/rest/v1/auth/</code>. Send your anon key as the{" "}
        <code>apikey</code> header. Do not put keys in URLs: query strings end up in logs and referrers.
      </p>
      <table>
        <thead>
          <tr><th>Method &amp; path</th><th>Body</th><th>Purpose</th></tr>
        </thead>
        <tbody>
          <tr><td><code>POST /api/rest/v1/auth/signup</code></td><td><code>{`{ email, password, firstName?, lastName? }`}</code></td><td>Create a user; tokens unless the project holds sign-in until the address is verified</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/signin</code></td><td><code>{`{ email, password }`}</code></td><td>Sign in, return tokens</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/verify-email</code></td><td><code>{`{ otp }`}</code></td><td>Confirm an email code</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/verify-email/resend</code></td><td><code>{`{ email }`}</code></td><td>Mail a new verification code</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/forgot-password</code></td><td><code>{`{ email }`}</code></td><td>Email a reset code</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/reset-password</code></td><td><code>{`{ otp, newPassword }`}</code></td><td>Set a new password</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/magic-link</code></td><td><code>{`{ email }`}</code></td><td>Email a magic-link code</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/magic-link/verify</code></td><td><code>{`{ otp }`}</code></td><td>Exchange code for tokens</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/refresh</code></td><td><code>{`{ refreshToken }`}</code></td><td>Refresh the access token</td></tr>
          <tr><td><code>GET /api/rest/v1/auth/me</code></td><td>—</td><td>Current user (Bearer token), with <code>provider</code> and <code>providers</code></td></tr>
          <tr><td><code>GET /api/rest/v1/auth/signin/:provider</code></td><td><code>?redirect_to=&amp;prompt=&amp;state=</code></td><td>Start a social-login redirect</td></tr>
          <tr><td><code>POST /api/rest/v1/auth/logout-url</code></td><td><code>{`{ redirectTo, idToken?, state? }`}</code></td><td>URL that ends the browser session</td></tr>
        </tbody>
      </table>
      <pre><code>{`curl -X POST "https://api.basefyio.com/api/rest/v1/auth/signin" \\
  -H "apikey: YOUR_ANON_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"email":"jane@example.com","password":"a-strong-password"}'`}</code></pre>

      {/* ── Securing data ──────────────────────────────── */}
      <h2>Using the token to protect data</h2>
      <p>
        Send the user&apos;s access token with your data requests and basefyio
        evaluates your <a href={docsPath("/docs/security")}>Row-Level Security</a> policies as
        that user — so people only ever read and write the rows they&apos;re
        allowed to. The SDK attaches the token automatically once the user is
        signed in.
      </p>
    </div>
  );
}
