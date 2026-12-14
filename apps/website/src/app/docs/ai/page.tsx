import type { Metadata } from "next";
import Link from "next/link";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio AI: store text as vectors in your project's own database (pgvector), search it semantically, and run retrieval over documents in your storage buckets — via the dashboard or REST API.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/ai", {
    title: "AI / Embeddings",
    description: pageDescription,
    openGraph: {
      title: "AI / Embeddings | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function AiDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>AI / Embeddings</h1>
      <p>
        Store text as <strong>vectors</strong> in your project&apos;s own database (pgvector) and
        search it by meaning instead of keywords. Vectors are produced by an{" "}
        <strong>embedding provider</strong> — OpenAI by default, or OpenRouter, Google Gemini, Voyage AI, Mistral AI, Cohere or Ollama (self-hosted)
        — chosen for the platform and overridable per project. On top of that, <strong>retrieval</strong>{" "}
        indexes files that already live in your storage buckets so an application can search and
        cite them.
      </p>
      <p>
        Keeping document data in the Data Engine (MongoDB) instead of tables? Store vector embeddings
        alongside each record there — vectors you compute, or vectors the platform computes from the
        record&apos;s text — and search an entity by similarity or by a text query: see{" "}
        <Link href="/docs/data-engine#vectors">Data Engine vectors</Link>. The routes on this page are for
        relational projects, where the platform embeds your text and stores it with pgvector.
      </p>

      <h2>In the dashboard</h2>
      <p>Open your project and choose <strong>AI / Embeddings</strong>.</p>
      <ul>
        <li><strong>Vector Search (pgvector)</strong> — enable it to create the pgvector extension and the embedding tables in your project database. Disabling keeps the tables.</li>
        <li><strong>Embedding provider</strong> — pick the provider and model for this project. Switching model can re-embed your existing vectors.</li>
        <li><strong>API key</strong> — use a per-project key for the selected provider instead of the platform&apos;s.</li>
        <li><strong>Where your data goes</strong> — the provider, model, country the text is sent to and the provider&apos;s retention statement. Your application can show the same information to its own users.</li>
        <li><strong>API Reference</strong> — endpoints, your keys and a quick start, ready to copy.</li>
      </ul>

      <h3>The basefyio AI assistant</h3>
      <p>
        The assistant panel in the dashboard (ask, plan and agent modes) is included in the <strong>Pro plan and above</strong> and in the grandfathered Legacy plan.{" "}
        In agent mode, read-only queries run on their own inside a read-only transaction; every statement that changes
        data or schema is shown to you first and runs only when you approve it, in order, stopping at the first error.
        The answer is written from the real results, and failed statements are reported as failed.
        On the Free plan, requests answer <code>403</code> with <code>code: &quot;AI_PLAN_REQUIRED&quot;</code> and an upgrade message,
        and the panel says so as soon as it opens: the message box is switched off and an upgrade link is shown, so nothing is
        sent that cannot be answered. Any refusal or error is shown in the conversation. The panel reads this from{" "}
        <code>GET /api/ai/availability?projectId=&lt;id&gt;</code>, which answers <code>{"{ available, code?, message? }"}</code>.
        The plan that counts is the team of the project you have open, otherwise your active team. Embeddings and retrieval over your own documents are not part of this limit.
      </p>

      <p>
        <strong>Your own key.</strong> In <em>Project settings &rarr; AI assistant provider</em> you can save an OpenAI, Google
        Gemini or Anthropic Claude key (and optionally a model). The key is checked with a one-token request before it is
        saved, stored encrypted and never shown again (only its last four characters). With a key saved, that project&apos;s
        assistant uses your provider and your bill on every plan, and the Pro requirement does not apply. Remove the key
        and the assistant goes back to the platform&apos;s model. The key is changed through{" "}
        <code>PUT /api/projects/:projectId/ai-config</code> (<code>{`{ provider, apiKey, model? }`}</code>), read with{" "}
        <code>GET</code> and removed with <code>DELETE</code>; it needs the credentials permission on the project&apos;s team.{" "}
        <code>POST /api/projects/:projectId/ai-config/test</code> checks a key (the one in the request, or the saved one)
        without saving it and answers with the provider&apos;s reason when it fails. If a saved key can no longer be read,
        the assistant says so and asks you to save it again; it never switches to the platform&apos;s key on its own, and
        provider error messages are shown with any key text removed. The key applies to the assistant only, not to embeddings.
      </p>

      <h3 id="plans-and-the-daily-limit">Plans and the daily limit</h3>
      <ul>
        <li>
          <strong>Your own provider key: unlimited on every plan.</strong> A project with its own key (or
          its own endpoint) is never gated or limited; its provider bills it directly.
        </li>
        <li>
          <strong>The platform&apos;s key: Pro plan and above</strong> (Business and Enterprise
          teams included). Below it, requests answer <code>403</code> with{" "}
          <code>EMBEDDING_PLAN_REQUIRED</code> and nothing is sent to the provider.
        </li>
        <li>
          <strong>1,000,000 tokens per project per day</strong> on the platform&apos;s key (UTC day). Above
          it, requests answer <code>429</code> with <code>EMBEDDING_DAILY_LIMIT</code> and the body says how
          much is left (<code>remaining</code>) and when it resets (<code>resetsAt</code>).
        </li>
        <li>
          This covers store, batch, search and re-embed here and the vectors the Data Engine computes for
          you. <code>GET /embeddings/status</code> reports <code>platformKeyAllowed</code> and{" "}
          <code>dailyTokens</code> (<code>limit</code>, <code>used</code>, <code>resetsAt</code>).
        </li>
      </ul>

      <h2>Store and search text</h2>
      <p>
        Public routes live under <code>{`${apiUrl}/api/rest/v1/embeddings`}</code> and take your
        key in the <code>apikey</code> header. Writes need the <strong>service key</strong>; search
        needs the anon key together with a signed-in user&apos;s token (or the service key).
      </p>
      <pre><code>{`API=${apiUrl}/api/rest/v1

# Store one text (embedded once per content + namespace)
curl -s -X POST $API/embeddings \\
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\
  -d '{"content":"To reset your password, open Settings > Security.","namespace":"docs","metadata":{"source":"faq"}}'

# Search by meaning
curl -s -X POST $API/embeddings/search \\
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\
  -d '{"query":"how do I reset my password","namespace":"docs","limit":10,"threshold":0.5}'
# [{ id, namespace, content, metadata, distance, score }]`}</code></pre>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Key</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>POST</td><td><code>/embeddings</code></td><td>service</td><td>Embed and store one text <code>{`{ content, namespace?, metadata? }`}</code></td></tr>
          <tr><td>POST</td><td><code>/embeddings/batch</code></td><td>service</td><td>Embed and store many <code>{`{ items: [...] }`}</code></td></tr>
          <tr><td>POST</td><td><code>/embeddings/search</code></td><td>anon + user</td><td>Semantic search <code>{`{ query, namespace?, threshold?, limit?, filter? }`}</code></td></tr>
          <tr><td>DELETE</td><td><code>/embeddings</code></td><td>service</td><td>Delete by <code>{`{ ids }`}</code></td></tr>
          <tr><td>DELETE</td><td><code>/embeddings/namespace</code></td><td>service</td><td>Delete a whole <code>{`{ namespace }`}</code></td></tr>
          <tr><td>GET</td><td><code>/embeddings/status</code></td><td>anon</td><td>Whether pgvector is enabled and how many vectors exist</td></tr>
          <tr><td>GET</td><td><code>/embeddings/disclosure</code></td><td>anon</td><td>Provider, model, vector width, country, retention</td></tr>
        </tbody>
      </table>
      <p className="text-sm">
        <code>threshold</code> is the maximum cosine distance, 0 to 2 (default 0.5), <code>limit</code>{" "}
        defaults to 10 and is capped at 100, and <code>filter</code> is an object of up to 10{" "}
        <code>metadata</code> keys that a result must all have with equal values. Storing the same text in
        the same namespace again returns the existing record.
      </p>

      <h2>Retrieval over your documents</h2>
      <p>
        Register files that are already in a storage bucket; they are chunked and embedded in the
        background, and you search the whole corpus. Because the vector store has no row-level
        policy, these routes need the <strong>service key</strong> or a dashboard session, and
        indexing and searching are metered against the embedding budget.
      </p>
      <pre><code>{`API=${apiUrl}/api

# Register a storage object (it must already exist in the bucket)
curl -s -X POST $API/projects/$PROJECT_ID/rag/documents \\
  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\
  -d '{"bucketName":"handbooks","objectKey":"hr/leave-policy.pdf","title":"Leave policy"}'

# Search — each hit names its source so you can cite it
curl -s "$API/projects/$PROJECT_ID/rag/search?q=how+many+days+of+leave&limit=5" \\
  -H "apikey: $SERVICE_KEY"
# [{ documentId, chunkIndex, title, text, score, distance, bucketName, objectKey }]`}</code></pre>
      <p>
        Routes under <code>{`${apiUrl}/api/projects/:projectId/rag`}</code>:
      </p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>POST</td><td><code>/documents</code></td><td>Register a storage object <code>{`{ bucketName, objectKey, title?, granularity?, chunkSize?, chunkOverlap? }`}</code> and queue indexing</td></tr>
          <tr><td>GET</td><td><code>/documents</code></td><td>List documents (<code>status</code>, <code>limit</code> 1–100, <code>offset</code>)</td></tr>
          <tr><td>GET</td><td><code>/index/status</code></td><td>Document counts per status</td></tr>
          <tr><td>POST</td><td><code>/index/reindex</code></td><td>Re-index one document or the whole project</td></tr>
          <tr><td>POST</td><td><code>/index/reindex-incomplete</code></td><td>Queue every document that is not <code>INDEXED</code></td></tr>
          <tr><td>GET</td><td><code>/search</code></td><td><code>?q=&amp;limit=&amp;threshold=</code> — <code>limit</code> 1–25 (default 8), <code>threshold</code> default 0.45</td></tr>
          <tr><td>GET</td><td><code>/usage</code></td><td>Embedding tokens spent on this project&apos;s corpus</td></tr>
        </tbody>
      </table>
      <p className="text-sm">
        A document moves <code>PENDING → PROCESSING → INDEXED</code>, or <code>FAILED</code>; if its
        source object changes it becomes <code>STALE</code> until re-indexed.
      </p>

      <h2>Notes &amp; limits</h2>
      <ul>
        <li>Vectors are stored at a fixed width of 1536 dimensions. A model with narrower vectors is zero-padded (cosine distance is unchanged); a wider model is refused.</li>
        <li>Switching a project to a different model re-embeds its existing vectors, up to a platform-set row limit.</li>
        <li>A <code>400</code> with <code>No OpenAI API key available</code> means neither the platform nor the project has a key for the selected provider.</li>
        <li>An anon key on a write returns <code>403</code>; deleting a namespace requires the service key.</li>
        <li>On the platform&apos;s key: <code>403 EMBEDDING_PLAN_REQUIRED</code> below the Pro plan, <code>429 EMBEDDING_DAILY_LIMIT</code> above 1,000,000 tokens per project per day. Your own key is never limited.</li>
      </ul>
    </div>
  );
}
