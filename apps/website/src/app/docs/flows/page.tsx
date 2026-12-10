import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio Flows: a named trigger plus an ordered list of actions (log, HTTP request), run in the background with a recorded result for every step — from the dashboard or the REST API.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/flows", {
    title: "Flows",
    description: pageDescription,
    openGraph: {
      title: "Flows | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function FlowsDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>Flows</h1>
      <p>
        A <strong>flow</strong> is a named <strong>trigger</strong> plus an ordered list of{" "}
        <strong>actions</strong>. When the flow is triggered, its actions run in order on the
        platform&apos;s background job queue, and every run is recorded with the result of each
        step. Use flows to call a webhook after something happens in your app, or to automate a
        routine call without running your own worker.
      </p>

      <h2>Concepts</h2>
      <table>
        <thead>
          <tr><th>Term</th><th>Meaning</th></tr>
        </thead>
        <tbody>
          <tr><td><strong>Trigger</strong></td><td><code>manual</code>, <code>webhook</code> or <code>schedule</code>. A <code>manual</code> flow runs from the dashboard&apos;s Run button or the <code>trigger</code> route. A <code>webhook</code> flow gets its own URL, <code>POST /api/webhooks/flows/:flowId</code>, and a secret shown once when it is saved; each call must carry <code>x-basefyio-webhook-signature: t=&lt;unix seconds&gt;,v1=&lt;HMAC-SHA256 of &quot;t.raw body&quot;, hex&gt;</code>, and the JSON body becomes the run&apos;s input. A timestamp more than 300 seconds from the server&apos;s clock, or a repeat of an accepted request, is refused with 401, so a captured request cannot be replayed. The older <code>x-basefyio-signature: sha256=&lt;HMAC-SHA256 of the raw body&gt;</code> header is still accepted but deprecated (its answers carry a <code>Deprecation</code> header). A <code>schedule</code> flow needs a 5-field cron expression in UTC (<code>trigger.cron</code>) and is checked every minute.</td></tr>
          <tr><td><strong>Action</strong></td><td>A step. <code>log</code> writes a message; <code>http.request</code> calls a URL (<code>method</code>, <code>url</code>, optional <code>headers</code> and <code>body</code>); <code>sql.read</code> runs one read-only <code>SELECT</code> on the project&apos;s database (<code>query</code>) and reports the row count and first rows.</td></tr>
          <tr><td><strong>Run</strong></td><td>One execution. It stores its status, the input it was given and one <code>{`{ type, ok, status?, detail? }`}</code> result per action.</td></tr>
        </tbody>
      </table>

      <h2>In the dashboard</h2>
      <p>Open your project and choose <strong>Flows</strong>.</p>
      <ul>
        <li><strong>New flow</strong> — give it a name, pick a trigger, and add one or more actions (a message to log, or a method and URL to call).</li>
        <li><strong>Run</strong> — trigger a flow now. A disabled flow cannot be run.</li>
        <li>Enable or disable a flow, review its recent runs, or delete it.</li>
      </ul>

      <h2>Definition</h2>
      <pre><code>{`{
  "name": "Notify on signup",
  "trigger": { "type": "manual" },
  "actions": [
    { "type": "log", "message": "new signup" },
    {
      "type": "http.request",
      "method": "POST",
      "url": "https://hooks.example.com/signup",
      "headers": { "Content-Type": "application/json" },
      "body": { "source": "basefyio" },
      "continueOnError": false
    }
  ],
  "enabled": true
}`}</code></pre>
      <ul>
        <li><code>name</code> is required, and there must be at least one action.</li>
        <li>If an action fails, the run stops — unless that action sets <code>continueOnError</code>.</li>
        <li>
          An <code>http.request</code> URL is checked when it runs: loopback, private and
          link-local addresses and the platform&apos;s own internal hosts are refused, so a flow
          cannot be used to reach internal services.
        </li>
      </ul>

      <h2 id="what-flows-do-not-do">What runs, and what does not (yet)</h2>
      <ul>
        <li>
          <strong>Template values.</strong> A log <code>message</code>, an <code>http.request</code> URL (path and
          query only, never the host), its header values and its body may use <code>{'{{input.who}}'}</code> (the
          run&apos;s input: the webhook body, or the <code>input</code> of the trigger route),{' '}
          <code>{'{{steps.0.status}}'}</code> (an earlier step&apos;s <code>ok</code>, <code>status</code>,{' '}
          <code>detail</code> or <code>type</code>, counting from 0), <code>{'{{run.id}}'}</code>,{' '}
          <code>{'{{flow.id}}'}</code> and <code>{'{{flow.name}}'}</code>. A missing value is empty, an object becomes
          its JSON, and values are URL-encoded inside a URL. A body string that is exactly one placeholder (
          <code>{'"{{input.order}}"'}</code>) keeps the value&apos;s type. Other <code>{'{{…}}'}</code> text is sent as
          written, and SQL queries take no template values.
        </li>
        <li>
          <strong>Run details.</strong> Open a flow, then a row under <em>Recent runs</em>: every step shows whether it
          passed, its HTTP status, its detail (the logged message, or the rows a SQL step read) and how long it took.
          The end of every run is also written to the project log (<code>flow.run_finished</code>).
        </li>
        <li>
          <strong>Run now with an input.</strong> The dashboard&apos;s Run button sends no input. The{' '}
          <strong>Run with input</strong> button (<code>{'{ }'}</code>) next to it takes an optional JSON value. From code,
          call the trigger route with the service key:{' '}
          <code>{'POST /api/projects/:projectId/flows/:id/trigger'}</code> with <code>{'{ "input": { … } }'}</code>.
        </li>
        <li>
          <strong>Retries and timeouts.</strong> A run that fails (an action fails without <code>continueOnError</code>)
          is retried once, from the first action, after about 3 seconds; the run shows its attempt number. Each{' '}
          <code>http.request</code> waits up to 10 seconds, or the <code>timeoutMs</code> you set (1000 to 30000). Redirects are not followed and a 3xx answer fails the step. A response larger than 1 MB fails the step. The run detail shows the first 2000 characters of each response to every member of the team; tokens, passwords, keys, cookies and secret header values in it are masked, but do not use a flow to call a service whose answer must stay private. Headers named like a credential (<code>Authorization</code>, <code>apikey</code>, <code>Cookie</code>, anything with <code>token</code>, <code>secret</code> or <code>key</code>) are shown as <code>***</code> once saved.
        </li>
        <li>
          <strong>Triggers and actions.</strong> Triggers are <code>manual</code>, <code>webhook</code> and{' '}
          <code>schedule</code>; there is no database-change or auth-event trigger. Actions are <code>log</code>,{' '}
          <code>http.request</code> and <code>sql.read</code> (read only); there is no write or e-mail action. To react to row changes, subscribe with{' '}
          <a href="/docs/realtime">Realtime</a> from a server and call the flow&apos;s webhook.
        </li>
      </ul>

      <h2>REST API</h2>
      <p>
        All routes are under <code>{`${apiUrl}/api/projects/:projectId/flows`}</code>. They need
        your project&apos;s <strong>service key</strong> (<code>apikey</code> header) or a dashboard
        session; the anon key is refused with 403.
      </p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>GET</td><td><code>/</code></td><td>List flows</td></tr>
          <tr><td>POST</td><td><code>/</code></td><td>Create a flow</td></tr>
          <tr><td>GET</td><td><code>/:id</code></td><td>One flow</td></tr>
          <tr><td>PATCH</td><td><code>/:id</code></td><td>Replace the definition</td></tr>
          <tr><td>DELETE</td><td><code>/:id</code></td><td>Delete — returns <code>{`{ deleted: true }`}</code></td></tr>
          <tr><td>POST</td><td><code>/:id/enable</code></td><td>Enable</td></tr>
          <tr><td>POST</td><td><code>/:id/disable</code></td><td>Disable</td></tr>
          <tr><td>POST</td><td><code>/:id/trigger</code></td><td>Run now. Optional body <code>{`{ "input": … }`}</code>; returns <code>{`{ runId, status }`}</code></td></tr>
          <tr><td>GET</td><td><code>/:id/runs</code></td><td>The last 50 runs, newest first</td></tr>
        </tbody>
      </table>

      <h3>Example</h3>
      <pre><code>{`API=${apiUrl}/api

# Create a flow
FLOW=$(curl -s $API/projects/$PROJECT_ID/flows \\
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\
  -d '{"name":"ping","trigger":{"type":"manual"},"actions":[{"type":"http.request","method":"GET","url":"https://example.com/health"}]}' \\
  | jq -r .id)

# Run it, then read the result of each step
curl -s -X POST $API/projects/$PROJECT_ID/flows/$FLOW/trigger \\
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\
  -d '{"input":{"reason":"test"}}'
curl -s $API/projects/$PROJECT_ID/flows/$FLOW/runs -H "apikey: $SERVICE_KEY"`}</code></pre>

      <h2>Errors</h2>
      <ul>
        <li><strong>400</strong> — a missing <code>name</code>, an unknown trigger or action type, no actions, an <code>http.request</code> without a <code>url</code>, or triggering a disabled flow (<code>Flow is disabled</code>).</li>
        <li><strong>403</strong> — the anon key, or a caller who is not a member of the project&apos;s team.</li>
        <li><strong>404</strong> — <code>Flow not found</code>.</li>
      </ul>
    </div>
  );
}
