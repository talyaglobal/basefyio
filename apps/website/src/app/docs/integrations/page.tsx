import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio Integrations: connect a project to GitHub, Vercel and Buildfyio, see commits and deployments, and sync your project's environment variables to Vercel or Buildfyio.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/integrations", {
    title: "Integrations",
    description: pageDescription,
    openGraph: {
      title: "Integrations | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function IntegrationsDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>Integrations</h1>
      <p>
        Connect a project to the tools you ship with. Three providers are supported today:{" "}
        <strong>GitHub</strong>, <strong>Vercel</strong> and <strong>Buildfyio</strong>. Each
        connection belongs to a single project; GitHub, Vercel and Buildfyio can also be connected once for
        your whole <strong>team</strong> and reused across projects.
      </p>

      <h2>Providers</h2>
      <table>
        <thead>
          <tr><th>Provider</th><th>What you get</th></tr>
        </thead>
        <tbody>
          <tr><td><strong>GitHub</strong></td><td>Link a repository and branch to the project, then see its recent commits and branches in the dashboard.</td></tr>
          <tr><td><strong>Vercel</strong></td><td>Link a Vercel project, see its deployments, and <strong>sync your basefyio environment variables</strong> to it in one click.</td></tr>
          <tr><td><strong>Buildfyio</strong></td><td>Link a Buildfyio project with an API token, see its deployments, and <strong>sync your basefyio environment variables</strong> to it in one click.</td></tr>
        </tbody>
      </table>

      <h2>In the dashboard</h2>
      <p>Open your project and choose <strong>Integrations</strong>.</p>
      <ul>
        <li><strong>GitHub</strong> — use the team&apos;s GitHub connection or provide a token, select a repository, then pick a branch (defaults to <code>main</code>). <strong>Disconnect</strong> removes the link.</li>
        <li><strong>Vercel</strong> — use the team&apos;s Vercel connection or provide a token, then select a Vercel project. <strong>Save Environment Variables</strong> pushes the variables below to that project; <strong>Disconnect</strong> removes the link.</li>
        <li><strong>Buildfyio</strong> — paste a Buildfyio API token (created in Buildfyio under <strong>Settings &rarr; API tokens</strong> with the <code>read</code> and <code>env:write</code> permissions), press <strong>Load projects</strong>, pick the workspace and project, then <strong>Connect Project</strong>. If your team has a Buildfyio connection and the project has no token of its own, the card says <strong>Using your team&apos;s Buildfyio connection</strong> and lists the projects straight away; <strong>Use a project API token instead</strong> switches to a token of the project&apos;s own, which always wins over the team connection. The token is stored encrypted and is never shown again. <strong>Sync Env</strong> pushes the variables below; <strong>Change</strong> switches project with the stored token; <strong>Disconnect</strong> removes the link and the token.</li>
        <li><strong>Team connections</strong> — a team can connect GitHub (OAuth or a personal access token), Vercel and Buildfyio once, and each project then picks the team connection instead of its own token. The connection lives in the organization&apos;s <strong>Members</strong> page, under <strong>Integrations</strong>; a project&apos;s Integrations page links there. Only members who can manage integrations (owners and admins by default) can connect or disconnect them. Disconnecting the team&apos;s Buildfyio connection unlinks the projects that used it; projects with their own Buildfyio token are not affected. Pressing <strong>Cancel</strong> on GitHub&apos;s screen brings you back with a &ldquo;connection was cancelled&rdquo; note and changes nothing.</li>
        <li><strong>Connect with Buildfyio</strong> — on the team&apos;s Buildfyio card, <strong>Connect with Buildfyio</strong> sends you to Buildfyio to sign in, pick the workspace and approve; you come back connected, and the card shows the account and <strong>Connected with OAuth</strong>. basefyio asks for the <code>read</code>, <code>env:read</code> and <code>env:write</code> permissions only (workspaces, projects, deployments and the environment variable sync; nothing that deploys). The access token is short-lived and basefyio renews it automatically; both tokens are stored encrypted and never shown. To end the connection, press <strong>Disconnect Buildfyio</strong> (basefyio also revokes it on Buildfyio) or revoke it in Buildfyio under <strong>Settings &rarr; API tokens</strong>; the card then shows <strong>Reconnect needed</strong>, as it does after 30 days without use. <strong>Use an API token instead</strong> keeps the pasted-token option (a token checked against Buildfyio, stored encrypted and never shown again); it is the only option on servers where Buildfyio sign-in is not set up.</li>
      </ul>

      <h3>Variables synced to Vercel and Buildfyio</h3>
      <table>
        <thead>
          <tr><th>Variable</th><th>Value</th></tr>
        </thead>
        <tbody>
          <tr><td><code>NEXT_PUBLIC_BASEFYIO_URL</code></td><td>The project&apos;s API base URL</td></tr>
          <tr><td><code>NEXT_PUBLIC_BASEFYIO_ANON_KEY</code></td><td>The anon key</td></tr>
          <tr><td><code>BASEFYIO_SERVICE_ROLE_KEY</code></td><td>The service key — keep it server-side</td></tr>
          <tr><td><code>DATABASE_URL</code>, <code>DIRECT_URL</code></td><td>Pooled and direct database connection strings</td></tr>
          <tr><td><code>PROJECT_ID</code></td><td>The project id</td></tr>
        </tbody>
      </table>
      <p className="text-sm">
        Existing variables with the same name are updated; the response reports how many were
        created and updated. On Buildfyio each variable is written to the production, preview and
        development targets, and the service key and both database URLs are saved as secret
        variables.
      </p>

      <h2>REST API</h2>
      <p>
        Routes are under <code>{`${apiUrl}/api/projects/:projectId/integrations`}</code> and need a
        dashboard session.
      </p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>PUT</td><td><code>/github</code></td><td>Connect <code>{`{ owner, repo, branch?, token? | useTeamToken, teamId? }`}</code></td></tr>
          <tr><td>GET</td><td><code>/github</code></td><td>Connection status</td></tr>
          <tr><td>DELETE</td><td><code>/github</code></td><td>Disconnect</td></tr>
          <tr><td>GET</td><td><code>/github/repos</code></td><td>List the token&apos;s repositories (<code>?token=</code>)</td></tr>
          <tr><td>GET</td><td><code>/github/commits</code></td><td>Recent commits of the linked repository</td></tr>
          <tr><td>GET</td><td><code>/github/branches</code></td><td>Branches of the linked repository</td></tr>
          <tr><td>PUT</td><td><code>/vercel</code></td><td>Connect <code>{`{ projectId, teamId?, token? | useTeamToken, sourceTeamId? }`}</code></td></tr>
          <tr><td>GET</td><td><code>/vercel</code></td><td>Connection status</td></tr>
          <tr><td>DELETE</td><td><code>/vercel</code></td><td>Disconnect</td></tr>
          <tr><td>GET</td><td><code>/vercel/projects</code></td><td>List Vercel projects (<code>?token=&amp;teamId=</code>)</td></tr>
          <tr><td>GET</td><td><code>/vercel/deployments</code></td><td>Recent deployments</td></tr>
          <tr><td>POST</td><td><code>/vercel/sync-env</code></td><td>Push the variables above to the linked Vercel project</td></tr>
          <tr><td>PUT</td><td><code>/buildfyio</code></td><td>Connect <code>{`{ orgId, projectId, token? }`}</code> (without <code>token</code> the project&apos;s stored token is used, else the team&apos;s Buildfyio connection)</td></tr>
          <tr><td>GET</td><td><code>/buildfyio</code></td><td>Connection status (never includes the token)</td></tr>
          <tr><td>DELETE</td><td><code>/buildfyio</code></td><td>Disconnect and delete the stored token</td></tr>
          <tr><td>GET</td><td><code>/buildfyio/projects</code></td><td>Workspaces and projects the token reaches (<code>?orgId=</code>; token in the <code>X-Buildfyio-Token</code> header, else the stored one, else the team connection)</td></tr>
          <tr><td>GET</td><td><code>/buildfyio/deployments</code></td><td>Recent deployments</td></tr>
          <tr><td>POST</td><td><code>/buildfyio/sync-env</code></td><td>Push the variables above to the linked Buildfyio project</td></tr>
        </tbody>
      </table>
      <pre><code>{`# Connect a GitHub repository, then read its latest commits
curl -s -X PUT ${apiUrl}/api/projects/$PROJECT_ID/integrations/github \\
  -H "Authorization: Bearer $SESSION_TOKEN" -H "Content-Type: application/json" \\
  -d '{"token":"ghp_...","owner":"my-org","repo":"my-app","branch":"main"}'
curl -s ${apiUrl}/api/projects/$PROJECT_ID/integrations/github/commits \\
  -H "Authorization: Bearer $SESSION_TOKEN"`}</code></pre>

      <h2>Notes</h2>
      <ul>
        <li>Connecting needs a token with access to the repository or Vercel project, or a team connection that already has one.</li>
        <li>Syncing writes your <strong>service key</strong> into Vercel or Buildfyio; only link a project you trust with it.</li>
        <li>Integrations are managed from the dashboard session; they are not available with a project API key.</li>
      </ul>
    </div>
  );
}
