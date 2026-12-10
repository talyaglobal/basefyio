import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "JavaScript / TypeScript SDK (basefyio-js) and client libraries for Python, Go, Dart / Flutter and Swift: queries, auth and storage from your app.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/sdk", {
    title: "SDK Reference",
    description: pageDescription,
    openGraph: {
      title: "SDK Reference | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function SdkDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>JavaScript / TypeScript SDK</h1>
      <p>
        The basefyio SDK provides a type-safe client for interacting with your
        project&apos;s database, authentication, and storage from any JavaScript
        or TypeScript environment.
      </p>

      <h2>Installation</h2>
      <pre><code>{`npm install basefyio-js`}</code></pre>

      <h2>Initialization</h2>
      <pre><code>{`import { createClient } from 'basefyio-js'

// Reads BASEFYIO_PROJECT_ID, BASEFYIO_ANON_KEY and BASEFYIO_API_URL from the
// environment automatically — a .env (e.g. written by \`basefyio link\`) is enough.
const bf = createClient()

// Or pass them explicitly:
const bf2 = createClient({
  apiUrl: '${apiUrl}',
  projectId: 'your-project-id',
  apiKey: 'your-anon-key',
})`}</code></pre>
      <table>
        <thead>
          <tr><th>Environment variable</th><th>Maps to</th></tr>
        </thead>
        <tbody>
          <tr><td><code>BASEFYIO_PROJECT_ID</code></td><td><code>projectId</code></td></tr>
          <tr><td><code>BASEFYIO_ANON_KEY</code></td><td><code>apiKey</code></td></tr>
          <tr><td><code>BASEFYIO_API_URL</code></td><td><code>apiUrl</code></td></tr>
        </tbody>
      </table>
      <table>
        <thead>
          <tr><th>Option</th><th>Type</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td><code>apiUrl</code></td><td>string</td><td>Base URL of the basefyio API</td></tr>
          <tr><td><code>projectId</code></td><td>string</td><td>Your project ID</td></tr>
          <tr><td><code>apiKey</code></td><td>string</td><td>Anon key (client-safe) or service key (server only)</td></tr>
          <tr><td><code>autoRefreshToken</code></td><td>boolean</td><td>Auto-refresh auth tokens (default: true)</td></tr>
          <tr><td><code>headers</code></td><td>object</td><td>Custom headers for every request</td></tr>
        </tbody>
      </table>

      <h2 id="client-libraries">Client libraries</h2>
      <p>
        The rest of this page is about the JavaScript / TypeScript client. Other languages have their
        own client for the same project API: sign users in and keep the session, read and write tables,
        run SQL with bound values and manage storage. They all send your project key in the{" "}
        <code>apikey</code> header and the signed-in user&apos;s token as a Bearer token, refresh the
        token before it expires, report failures with the HTTP status, code and message, and refuse
        query mistakes (an unknown filter operator, a negative limit) before any request is sent.
      </p>
      <table>
        <thead>
          <tr><th>Language</th><th>Install</th><th>Covers</th></tr>
        </thead>
        <tbody>
          <tr><td>TypeScript / JavaScript</td><td><code>npm install basefyio-js</code> (npm registry)</td><td>Auth, tables, SQL, storage, realtime, passkeys, bot protection</td></tr>
          <tr><td>Python</td><td>From the repository: <code>pip install packages/sdk-python</code>. Not on PyPI yet.</td><td>Auth, tables, SQL, storage</td></tr>
          <tr><td>Go</td><td><code>go get github.com/talyaglobal/basefyio/packages/sdk-go</code> (a Go module in this repository)</td><td>Auth, tables, SQL, storage</td></tr>
          <tr><td>Dart / Flutter</td><td>A git dependency in <code>pubspec.yaml</code> (below). Not on pub.dev.</td><td>Auth, tables, SQL, storage; every Flutter platform, the web included</td></tr>
          <tr><td>Swift (iOS 15+, macOS 12+, tvOS 15+, watchOS 8+)</td><td>The Swift package in <code>packages/sdk-swift</code>, product <code>Basefyio</code>. Clone the repository and add it as a local package; it is not published in a registry.</td><td>Auth, tables, SQL, storage</td></tr>
        </tbody>
      </table>
      <p>
        The Python, Go, Dart and Swift clients do not include realtime or passkeys; use the JavaScript
        client, or the HTTP routes in the <a href="/docs/realtime">Realtime</a> and{" "}
        <a href="/docs/auth">Authentication</a> docs, for those. A read returns at most 1000 rows per request,
        so page with a range or offset.
      </p>
      <p>The first query in each language, against a table named <code>todos</code>:</p>
      <pre><code>{`# Python
import basefyio
bf = basefyio.create_client(url="https://api.basefyio.com", key="<anon key>", project_id="<project id>")
res = bf.from_("todos").select("id,title").eq("done", False).limit(20).execute()
print(res.data)`}</code></pre>
      <pre><code>{`// Go
bf, err := basefyio.NewClient(basefyio.Options{
    URL: "https://api.basefyio.com", Key: os.Getenv("BASEFYIO_ANON_KEY"), ProjectID: "<project id>",
})
res, err := bf.From("todos").Select("id,title").Eq("done", false).Limit(20).Execute()`}</code></pre>
      <pre><code>{`# pubspec.yaml (Dart / Flutter)
dependencies:
  basefyio:
    git:
      url: https://github.com/talyaglobal/basefyio
      path: packages/sdk-dart

// Dart
final bf = BasefyioClient(url: 'https://api.basefyio.com', key: '<anon key>', projectId: '<project id>');
final res = await bf.from('todos').select('id,title').eq('done', false).limit(20).execute();`}</code></pre>
      <pre><code>{`// Swift (Package.swift: .package(path: "../basefyio/packages/sdk-swift"))
import Basefyio
let bf = try BasefyioClient(url: "https://api.basefyio.com", key: "<anon key>", projectId: "<project id>")
let res = try await bf.from("todos").select("id,title").eq("done", false).limit(20).execute()`}</code></pre>
      <p>
        Every package has its own README in <code>packages/</code> with the full surface. The reference
        for all of them is{" "}
        <a href="https://github.com/talyaglobal/basefyio/blob/main/docs/reference/client-libraries.md">docs/reference/client-libraries.md</a>.
      </p>

      {/* ── Database ────────────────────────────────── */}
      <h2>Starter app</h2>
      <p>
        The repository includes a small Next.js app under <code>examples/nextjs-starter</code>. It signs users up and in,
        keeps a per-user todo list protected by row-level security, uploads files and refreshes other tabs live. Copy the folder, run its <code>schema.sql</code> in the SQL
        editor, add your project id and anon key to <code>.env.local</code>, and start it with <code>npm run dev</code>.
      </p>

      <h2>Database</h2>

      <h3>Query Builder</h3>
      <p>
        <code>bf.from(table)</code> returns a chainable query builder.
      </p>
      <pre><code>{`// Select all posts
const { data, error } = await bf.from('posts').select()

// Select specific columns with filters
const { data } = await bf.from('posts')
  .select('id, title, created_at')
  .eq('status', 'published')
  .order('created_at', { ascending: false })
  .limit(10)

// Insert
const { data } = await bf.from('posts')
  .insert({ title: 'Hello', body: 'World' })

// Update
const { data } = await bf.from('posts')
  .update({ title: 'Updated' })
  .eq('id', 1)

// Delete
const { error } = await bf.from('posts')
  .delete()
  .eq('id', 1)

// Upsert
const { data } = await bf.from('posts')
  .upsert({ id: 1, title: 'Upserted' }, { onConflict: 'id' })`}</code></pre>
      <p>
        <code>update()</code> and <code>delete()</code> require at least one filter. Without one they throw before
        anything is sent, so a missing <code>.eq()</code> can never change or remove a whole table. To change every
        row on purpose, write the statement yourself with <code>bf.sql()</code>.
      </p>

      <h3>Related tables</h3>
      <p>
        Name a related table in the column list to load it through its foreign key. Such a select goes to the table
        data API instead of SQL; filters, <code>or()</code>, <code>order()</code>, paging and <code>single()</code> work
        the same.
      </p>
      <pre><code>{`const { data } = await bf.from('people')
  .select('id, name, company:companies(name)')
  .eq('active', true)
// [{ id: 1, name: 'Ada', company: { name: 'Acme' } }]`}</code></pre>

      <h3>Filters</h3>
      <table>
        <thead>
          <tr><th>Method</th><th>SQL Equivalent</th><th>Example</th></tr>
        </thead>
        <tbody>
          <tr><td><code>.eq(col, val)</code></td><td><code>= val</code></td><td><code>.eq(&apos;status&apos;, &apos;active&apos;)</code></td></tr>
          <tr><td><code>.neq(col, val)</code></td><td><code>!= val</code></td><td><code>.neq(&apos;role&apos;, &apos;admin&apos;)</code></td></tr>
          <tr><td><code>.gt(col, val)</code></td><td><code>&gt; val</code></td><td><code>.gt(&apos;age&apos;, 18)</code></td></tr>
          <tr><td><code>.gte(col, val)</code></td><td><code>&gt;= val</code></td><td><code>.gte(&apos;score&apos;, 90)</code></td></tr>
          <tr><td><code>.lt(col, val)</code></td><td><code>&lt; val</code></td><td><code>.lt(&apos;price&apos;, 100)</code></td></tr>
          <tr><td><code>.lte(col, val)</code></td><td><code>&lt;= val</code></td><td><code>.lte(&apos;qty&apos;, 0)</code></td></tr>
          <tr><td><code>.like(col, pattern)</code></td><td><code>LIKE</code></td><td><code>.like(&apos;name&apos;, &apos;%john%&apos;)</code></td></tr>
          <tr><td><code>.ilike(col, pattern)</code></td><td><code>ILIKE</code></td><td><code>.ilike(&apos;name&apos;, &apos;%john%&apos;)</code></td></tr>
          <tr><td><code>.is(col, val)</code></td><td><code>IS</code></td><td><code>.is(&apos;deleted_at&apos;, null)</code></td></tr>
          <tr><td><code>.in(col, vals)</code></td><td><code>IN (...)</code></td><td><code>.in(&apos;id&apos;, [1,2,3])</code></td></tr>
          <tr><td><code>.not(col, op, val)</code></td><td><code>NOT</code></td><td><code>.not(&apos;status&apos;, &apos;eq&apos;, &apos;draft&apos;)</code></td></tr>
          <tr><td><code>.or(callback)</code></td><td><code>OR</code></td><td><code>.or(q =&gt; q.eq(&apos;status&apos;, &apos;active&apos;).eq(&apos;role&apos;, &apos;admin&apos;))</code></td></tr>
        </tbody>
      </table>

      <h3>Modifiers</h3>
      <table>
        <thead>
          <tr><th>Method</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td><code>.order(col, opts?)</code></td><td>Sort results. <code>{`{ ascending: false }`}</code></td></tr>
          <tr><td><code>.limit(n)</code></td><td>Limit number of rows</td></tr>
          <tr><td><code>.offset(n)</code></td><td>Skip rows</td></tr>
          <tr><td><code>.range(from, to)</code></td><td>Pagination range</td></tr>
          <tr><td><code>.single()</code></td><td>Return single object (error if not exactly one)</td></tr>
          <tr><td><code>.maybeSingle()</code></td><td>Return single object or null (error if more than one)</td></tr>
        </tbody>
      </table>

      <h3>Raw SQL</h3>
      <pre><code>{`const { data, error } = await bf.sql('SELECT COUNT(*) FROM users')

const { data } = await bf.listTables()
const { data } = await bf.getColumns('posts')`}</code></pre>

      <h3>Database functions (rpc)</h3>
      <p>
        A function in the <code>public</code> schema is callable by name, with its arguments as an object. The
        result is the function&apos;s rows; a failed call throws, with the API&apos;s message.
      </p>
      <pre><code>{`// { data, error }, never throws
const { data, error } = await bf.rpc('add_to_cart', { product_id: 42, qty: 2 }, { throwOnError: false })

// the rows; throws on failure
const rows = await bf.rpc('add_to_cart', { product_id: 42, qty: 2 })

try {
  await bf.rpc('settle_order', { order_id: id })
} catch (err) {
  console.error(err.message) // e.g. the function is SECURITY DEFINER and the caller is anonymous
}`}</code></pre>
      <p>
        A <code>SECURITY DEFINER</code> function runs as its owner, outside row-level security, so it cannot be
        called with only the anon key: sign the user in, or call it from your server with the service key. To open one
        function to visitors who are not signed in (an invitation lookup before sign-up, say), revoke it from{' '}
        <code>PUBLIC</code> and grant it to <code>anon</code> over the direct database connection:{' '}
        <code>
          REVOKE EXECUTE ON FUNCTION public.get_invitation_details(text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION
          public.get_invitation_details(text) TO anon;
        </code>{' '}
        A new function carries default grants, so nothing opens without the revoke.
      </p>

      {/* ── Auth ────────────────────────────────────── */}
      <h2>Authentication</h2>
      <p>
        All auth methods are under <code>bf.auth</code>.
      </p>

      <h3>Sign Up &amp; Sign In</h3>
      <pre><code>{`// Sign up
const { data, error } = await bf.auth.signUp({
  email: 'user@example.com',
  password: 'securepassword',
})

// Sign in
const { data, error } = await bf.auth.signIn({
  email: 'user@example.com',
  password: 'securepassword',
})

// Sign out
await bf.auth.signOut()`}</code></pre>

      <h3>Email Verification</h3>
      <pre><code>{`// User receives OTP via email after sign up
const { data, error } = await bf.auth.verifyEmail('123456', { email: 'ada@example.com' })`}</code></pre>

      <h3>Password Reset</h3>
      <pre><code>{`// Request reset
await bf.auth.forgotPassword('user@example.com')

// Reset with OTP
await bf.auth.resetPassword('123456', 'newpassword', { email: 'ada@example.com' })`}</code></pre>

      <h3>Magic Link</h3>
      <pre><code>{`// Send magic link
await bf.auth.sendMagicLink('user@example.com')

// Verify (from email link)
const { data } = await bf.auth.verifyMagicLink('otp-from-url', { email: 'ada@example.com' })`}</code></pre>

      <h3>OAuth</h3>
      <pre><code>{`// Redirect to Google
const { data } = await bf.auth.signInWithProvider('google', {
  redirectTo: 'https://myapp.com/auth/callback',
})
// data.url → redirect user to this URL

// On callback page
const { data, error } = await bf.auth.handleProviderCallback()`}</code></pre>

      <h3>Session Management</h3>
      <pre><code>{`const user = await bf.auth.getUser()
const session = await bf.auth.getSession()
const token = bf.auth.getAccessToken()

// Listen to auth changes
bf.auth.onAuthStateChange((event, session) => {
  // event: 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED'
})`}</code></pre>
      <p>
        By default the session lives in memory, so a reload signs the user out. Turn on persistence to keep it:{' '}
        <code>{"createClient({ ..., auth: { persistSession: true } })"}</code> stores it in{' '}
        <code>localStorage</code> in a browser. For server-side rendering pass your own store, any object with{' '}
        <code>getItem</code>, <code>setItem</code> and <code>removeItem</code> (each may return a Promise), and{' '}
        <code>await bf.auth.initialize()</code> before the first signed-in call:
      </p>
      <pre><code>{`const bf = createClient({
  projectId, apiKey,
  auth: {
    storage: {
      getItem: (k) => jar.get(k)?.value ?? null,          // jar = await cookies() in Next.js
      setItem: (k, v) => jar.set(k, v, { httpOnly: true, secure: true, path: '/' }),
      removeItem: (k) => jar.delete(k),
    },
  },
})
await bf.auth.initialize()`}</code></pre>

      <h3>Other Auth Methods</h3>
      <table>
        <thead>
          <tr><th>Method</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td><code>signOut({`{ scope? }`})</code></td><td>End the session on the server; <code>&apos;others&apos;</code> or <code>&apos;global&apos;</code> for other devices</td></tr>
          <tr><td><code>signInAnonymously()</code></td><td>Session without an account (when the project allows anonymous sign-in)</td></tr>
          <tr><td><code>upgradeAnonymous({`{ email, password }`})</code></td><td>Turn the anonymous user into an email/password account, same user id</td></tr>
          <tr><td><code>isAnonymous()</code></td><td>Whether the current session is anonymous</td></tr>
          <tr><td><code>enrollMfa()</code> / <code>verifyMfaEnrollment(code)</code></td><td>Add an authenticator app; returns recovery codes</td></tr>
          <tr><td><code>verifyMfa(challengeId, code)</code></td><td>Finish a sign-in that asked for a second factor</td></tr>
          <tr><td><code>changeEmail(newEmail)</code></td><td>Request email change</td></tr>
          <tr><td><code>confirmChangeEmail(otp)</code></td><td>Confirm with OTP</td></tr>
          <tr><td><code>requestReauth()</code></td><td>Request re-authentication OTP</td></tr>
          <tr><td><code>verifyReauth(otp)</code></td><td>Verify re-auth</td></tr>
          <tr><td><code>inviteUser(email)</code></td><td>Invite user (service key only)</td></tr>
          <tr><td><code>refreshSession()</code></td><td>Manually refresh tokens</td></tr>
          <tr><td><code>setAccessToken(token)</code></td><td>Set token manually</td></tr>
        </tbody>
      </table>

      {/* ── Storage ─────────────────────────────────── */}
      <h2>Storage</h2>
      <p>
        S3-compatible file storage via <code>bf.storage</code>.
      </p>

      <h3>Bucket Management</h3>
      <pre><code>{`// List buckets
const { data } = await bf.storage.listBuckets()

// Create bucket
await bf.storage.createBucket('avatars', { public: true })

// Delete bucket
await bf.storage.deleteBucket('avatars')

// Update bucket
await bf.storage.updateBucket('avatars', { public: false })

// Upload limits: largest file and accepted types (413 / 415 on upload)
await bf.storage.updateBucket('avatars', { fileSizeLimit: '5MB', allowedMimeTypes: ['image/*'] })`}</code></pre>

      <h3>File Operations</h3>
      <pre><code>{`const bucket = bf.storage.from('avatars')

// Upload
const { data, error } = await bucket.upload(
  'user-123/photo.jpg',
  file,
  { contentType: 'image/jpeg' }
)

// Download
const { data } = await bucket.download('user-123/photo.jpg')

// List files
const { data } = await bucket.list('user-123/')

// Signed URL (temporary access). data is { url, expiresIn }.
// The lifetime is in seconds: pass a number or { expiresIn }.
const { data } = await bucket.createSignedUrl('user-123/photo.jpg', 3600)

// Signed upload URL: someone without a key can upload this one object (2 hours).
// The upload still counts against the plan and the bucket's rules; no overwrite unless upsert.
const { data: up } = await bucket.createSignedUploadUrl('user-123/avatar.png', { upsert: false })
// up.signedUrl to hand out, or upload with the token:
await bucket.uploadToSignedUrl('user-123/avatar.png', up.token, file)

// Download-route URL (a plain string). It carries the anon key as ?apikey=, so a
// browser can open it for a public object; for a private one use createSignedUrl().
const url = bucket.getPublicUrl('user-123/photo.jpg')

// Delete
await bucket.remove(['user-123/photo.jpg', 'user-123/old.jpg'])`}</code></pre>
    </div>
  );
}
