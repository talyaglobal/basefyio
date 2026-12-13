import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio Storage: S3-compatible file storage with public/private buckets, folders, uploads, downloads, signed URLs, and public links — via the SDK or REST API.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/storage", {
    title: "Storage",
    description: pageDescription,
    openGraph: {
      title: "Storage | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function StorageDocs() {
  const apiUrl = getPublicApiUrl();
  const storageHost = "storage.basefyio.com";

  return (
    <div>
      <h1>Storage</h1>
      <p>
        Every project gets <strong>S3-compatible object storage</strong>. You organize files
        into <strong>buckets</strong>, and each bucket can be <strong>private</strong> (access
        through your app / signed URLs) or <strong>public</strong> (files served directly over a
        permanent URL). Use it for avatars, uploads, exports, static assets, and more.
      </p>

      <h2>Concepts</h2>
      <table>
        <thead>
          <tr><th>Term</th><th>Meaning</th></tr>
        </thead>
        <tbody>
          <tr><td><strong>Bucket</strong></td><td>A top-level container for files. Created public or private.</td></tr>
          <tr><td><strong>Object</strong></td><td>A single file, addressed by its path (e.g. <code>user-123/avatar.png</code>).</td></tr>
          <tr><td><strong>Folder</strong></td><td>A path prefix. There are no real directories — a <code>/</code> in the path groups files. <code>avatars/2026/pic.png</code> lives in the <code>avatars/2026/</code> folder.</td></tr>
          <tr><td><strong>Public bucket</strong></td><td>Objects are readable by anyone at a permanent URL, no token. Good for assets. The bucket itself is not listed: only someone with a file's URL can read it. Pages, SVG, XML and scripts are served as downloads, never run in the browser.</td></tr>
          <tr><td><strong>Private bucket</strong></td><td>Objects require your app&apos;s session or a time-limited <em>signed URL</em>.</td></tr>
        </tbody>
      </table>

      {/* ── Buckets ─────────────────────────────────── */}
      <h2>Buckets</h2>
      <p>Manage buckets with <code>bf.storage</code>.</p>
      <pre><code>{`import { createClient } from 'basefyio-js'
const bf = createClient()

// Create a bucket (private by default)
await bf.storage.createBucket('avatars')

// Create a PUBLIC bucket
await bf.storage.createBucket('assets', { public: true })

// List all buckets
const { data: buckets } = await bf.storage.listBuckets()
// [{ name, public, objectCount, totalSize, createdAt, fileSizeLimit, allowedMimeTypes }]

// Change visibility (public ↔ private)
await bf.storage.updateBucket('avatars', { public: true })

// Upload limits: largest file and accepted types (image/* matches every image type)
await bf.storage.createBucket('photos', { fileSizeLimit: '5MB', allowedMimeTypes: ['image/*'] })
await bf.storage.updateBucket('photos', { fileSizeLimit: 10 * 1024 * 1024 })
await bf.storage.updateBucket('photos', { allowedMimeTypes: null }) // any type again

// Delete a bucket (must be empty; a bucket with files answers 409)
await bf.storage.deleteBucket('avatars')

// Delete a bucket and every file in it
await bf.storage.deleteBucket('avatars', { force: true })`}</code></pre>
      <p className="text-sm">
        Bucket names are 3–63 characters, lowercase letters, numbers and hyphens, and can&apos;t
        start or end with a hyphen.
      </p>
      <h3>Upload limits</h3>
      <p className="text-sm">
        A bucket can cap the size of one file (<code>fileSizeLimit</code>: bytes, or a size such
        as <code>&quot;5MB&quot;</code> or <code>&quot;1.5 GB&quot;</code>; 1 MB = 1024 KB) and the
        media types it accepts (<code>allowedMimeTypes</code>: <code>image/png</code>,
        <code>image/*</code>, <code>*/*</code>). <code>null</code> removes a limit. Every upload
        route checks them when the file arrives: the SDK and REST uploads, signed upload URLs,
        resumable uploads, the dashboard, and a copy or move into another bucket. A file over the
        limit is refused with <code>413</code>, a type outside the list with <code>415</code>, and
        the message names the bucket and its limit. Files already in the bucket are never
        re-checked when you tighten a limit. Your plan&apos;s storage quota and the per-upload
        ceiling still apply, so the strictest limit wins. A bucket body with a field the API does
        not know is refused with <code>400</code>. In the dashboard (Storage, bucket, Settings) the
        size takes decimals such as <code>0.5</code> MB, and a value the form cannot use is shown
        under the field. The saved limits appear in the bucket list and on the settings tab.
      </p>
      <p className="text-sm">
        A bucket belongs to the project that created it, and every route checks that before
        it reads or writes anything. A bucket your project does not own answers exactly like a
        missing one (<code>404 Bucket &quot;name&quot; not found</code>). A name that would land
        in another project&apos;s storage namespace is refused with a 409; choose a different
        name.
      </p>

      {/* ── Upload ──────────────────────────────────── */}
      <h2>Uploading files</h2>
      <p>
        Scope operations to a bucket with <code>bf.storage.from(bucket)</code>. The path may
        include <code>/</code> to place the file in a folder — parent folders are created
        implicitly.
      </p>
      <pre><code>{`const bucket = bf.storage.from('avatars')

// Upload (browser File/Blob, Uint8Array or ArrayBuffer)
const { data, error } = await bucket.upload(
  'user-123/avatar.png',   // path — the "user-123/" folder is implied
  file,
  { contentType: 'image/png' }
)

// Uploading to the same path overwrites the existing object.`}</code></pre>
      <blockquote>
        A single upload request accepts files up to 500&nbsp;MB by default (a self-hosted install can change
        this with <code>STORAGE_MAX_UPLOAD_MB</code>); a larger file is refused with 413. For bigger files, use
        <code> uploadResumable()</code>, which sends them in chunks and continues from the last chunk the
        server stored after a dropped connection. For folders, see the dashboard&apos;s
        <strong> Upload folder</strong> action below.
      </blockquote>
      <p className="text-sm">
        The TUS protocol endpoint (<code>/storage/v1/upload/resumable</code>) and the S3 path under{" "}
        <code>/storage/v1/s3</code> are not offered: use <code>uploadResumable()</code> for resumable
        uploads, or an <a href="#s3-access-keys">S3 access key</a> against the storage host, which accepts
        S3 multipart uploads.
      </p>

      {/* ── List ────────────────────────────────────── */}
      <h2>Listing files &amp; folders</h2>
      <pre><code>{`// List the bucket root
const { data } = await bf.storage.from('avatars').list()

// List inside a folder (prefix)
const { data } = await bf.storage.from('avatars').list('user-123/')
// Entries with a "prefix" field are folders; entries with "name" are files:
// { name, size, lastModified, etag }  |  { prefix: 'user-123/' }`}</code></pre>

      {/* ── Download ─────────────────────────────────── */}
      <h2>Downloading files</h2>
      <pre><code>{`// Download as a Blob
const { data: blob } = await bf.storage.from('avatars').download('user-123/avatar.png')

// Delete one or more files
await bf.storage.from('avatars').remove([
  'user-123/avatar.png',
  'user-123/old.png',
])`}</code></pre>

      {/* ── Public vs signed ─────────────────────────── */}
      <h2>Public links &amp; signed URLs</h2>
      <p>
        <strong>Public bucket</strong> — objects are served directly, no token, at a permanent URL:
      </p>
      <pre><code>{`https://${storageHost}/<internal-bucket>/<path>`}</code></pre>
      <p>
        From the dashboard (<strong>Storage</strong> tab) you can copy the public link for the
        whole bucket, any folder, or an individual file — and toggle a bucket public/private.
        For a private bucket, generate a <strong>time-limited signed URL</strong> instead:
      </p>
      <pre><code>{`// Temporary signed URL for a private object (default 1 hour, max 7 days)
const { data } = await bf.storage.from('reports').createSignedUrl(
  'q1/summary.pdf',
  { expiresIn: 3600 }   // seconds
)
// data.url  data.expiresIn`}</code></pre>
      <blockquote>
        A folder/bucket public link is the <em>base URL</em> for its objects — appending a file
        path yields a working link. Object storage has no anonymous directory listing, so the
        base URL alone won&apos;t list contents.
      </blockquote>

      <h2>Image transformations</h2>
      <p>
        The public link above serves the file exactly as stored: the object store behind it ignores
        query parameters, so <code>?width=</code> or <code>?format=webp</code> on that URL returns
        the original image. Resizing and re-encoding happen on the API&apos;s render route instead,
        which works for every project and always takes a key:
      </p>
      <pre><code>{`# Public bucket: the anon key is enough, in the apikey header or as ?apikey= (for <img src>)
GET https://api.basefyio.com/api/projects/<projectId>/storage/buckets/<bucket>/objects/render?path=<path>&width=320&height=320&format=webp&quality=70&apikey=<anon key>

# Private bucket: the service key (server side only) or a signed-in user's access token.
# The anon key alone is refused unless an access rule on the bucket allows public reads.

// SDK: builds the first URL, anon key included
bf.storage.from('avatars').getPublicUrl('u1/me.png', { transform: { width: 128, height: 128, format: 'webp' } })`}</code></pre>
      <h3>Without a key (Supabase-compatible storage API)</h3>
      <p>
        A second route serves a public bucket with no key at all. It belongs to the
        Supabase-compatible storage API, which is <strong>off by default</strong>: there is no
        switch for it in the dashboard, and only a platform administrator can turn it on for a
        project. Until then the route answers <em>The Supabase-compatible API is not enabled for
        this project</em>. The project id is part of the path; without
        the <code>/api/p/&lt;projectId&gt;</code> prefix the answer is <em>Project reference
        missing</em>.
      </p>
      <pre><code>{`GET https://api.basefyio.com/api/p/<projectId>/storage/v1/render/image/public/<bucket>/<path>?width=320&format=webp`}</code></pre>
      <ul>
        <li><code>width</code>, <code>height</code>: pixels, at most 4096 each.</li>
        <li><code>fit</code> (or <code>resize</code> on the storage v1 route): <code>cover</code> (default), <code>contain</code>, <code>fill</code>, <code>inside</code>, <code>outside</code>.</li>
        <li><code>format</code>: <code>jpeg</code>, <code>png</code>, <code>webp</code>, <code>avif</code>; without it the source format is kept.</li>
        <li><code>quality</code>: 1–100 for lossy formats.</li>
      </ul>
      <p>
        The source must be an image (415 otherwise) of at most 25 MB (413). A render is cached for an
        hour and answers <code>304</code> to a matching <code>If-None-Match</code>. An invalid
        parameter is a <code>400</code> naming it, never a silent original.
      </p>

      {/* ── Dashboard ───────────────────────────────── */}
      <h2>Caching public files</h2>
      <p>
        Downloads from a <strong>public</strong> bucket carry <code>Cache-Control: public, max-age=60</code> on basefyio cloud (300 by default when self-hosting; the
        operator can change it), an <code>ETag</code> and a <code>Last-Modified</code>, and answer
        <code>304</code> to a matching <code>If-None-Match</code>. Private buckets and any file covered by an access rule
        answer <code>private, no-cache</code>, so a cache in front never serves them to someone else. A file that is replaced can still be served from a cache until its <code>max-age</code> ends (60 seconds on basefyio cloud). Point your files at a
        cache host by passing <code>cdnUrl</code> to <code>createClient</code>: <code>getPublicUrl()</code> then returns links on that host.
      </p>
      <pre><code>{`const bf = createClient({ projectId, apiKey, cdnUrl: 'https://cdn.basefyio.com' })
bf.storage.from('assets').getPublicUrl('logo.png')
// https://cdn.basefyio.com/api/projects/<id>/storage/buckets/assets/objects/download?path=logo.png&apikey=…`}</code></pre>

      <h2>In the dashboard</h2>
      <p>The <strong>Storage</strong> tab adds workflows beyond the SDK:</p>
      <ul>
        <li><strong>New folder</strong> — create an empty folder in the current location.</li>
        <li><strong>Upload folder</strong> — upload a whole local folder, preserving its
          structure; if files already exist you&apos;re asked to overwrite or skip them.</li>
        <li><strong>Public link</strong> — copy a shareable URL for a public bucket, folder, or file.</li>
        <li>Toggle a bucket between <strong>public</strong> and <strong>private</strong>.</li>
        <li><strong>Preview</strong> — click a file to open it in a viewer with a Download button.
          Images, PDFs and text files have a preview; other types say they have none.</li>
        <li><strong>List or grid</strong> — switch the file browser between the two views; the
          choice is remembered in your browser.</li>
        <li><strong>Bucket settings</strong> — set the size limit (with a unit) and the accepted
          file types; the bucket list shows both.</li>
      </ul>

      {/* ── REST ────────────────────────────────────── */}
      <h2>REST API</h2>
      <p>All routes are under <code>{`${apiUrl}/api/projects/:projectId/storage`}</code> and require your API key / session.</p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>GET</td><td><code>/buckets</code></td><td>List buckets</td></tr>
          <tr><td>POST</td><td><code>/buckets</code></td><td>Create bucket <code>{`{ name, public, accessRule, fileSizeLimit, allowedMimeTypes }`}</code>. A private bucket starts with the <code>owner-only</code> access rule unless <code>accessRule</code> names another (<code>authenticated-read</code>, <code>public-read</code>, or <code>default</code> for no rule)</td></tr>
          <tr><td>PATCH</td><td><code>/buckets/:bucket</code></td><td>Visibility and upload limits <code>{`{ public, fileSizeLimit, allowedMimeTypes }`}</code>; send at least one, unknown fields answer 400</td></tr>
          <tr><td>DELETE</td><td><code>/buckets/:bucket</code></td><td>Delete bucket</td></tr>
          <tr><td>GET</td><td><code>/buckets/:bucket/public-url?path=</code></td><td>Public URL (public buckets)</td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/folders</code></td><td>Create folder <code>{`{ path }`}</code></td></tr>
          <tr><td>GET</td><td><code>/buckets/:bucket/objects?prefix=</code></td><td>List objects/folders; optional <code>limit</code> (1-1000), <code>offset</code>, <code>sortBy</code> (<code>name</code>, <code>size</code>, <code>lastModified</code>), <code>order</code></td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/objects?path=</code></td><td>Upload (multipart <code>file</code>)</td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/objects/exists</code></td><td>Which of <code>{`{ paths }`}</code> exist</td></tr>
          <tr><td>GET</td><td><code>/buckets/:bucket/objects/download?path=</code></td><td>Download a file</td></tr>
          <tr><td>GET</td><td><code>/buckets/:bucket/objects/url?path=&amp;expiry=</code></td><td>Signed URL: <code>expiry</code> (or <code>expiresIn</code>) 60 to 604800 seconds (default 3600); 404 for a missing object</td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/objects/move</code></td><td>Move into a folder <code>{`{ sources, destFolder }`}</code>; 409 if a destination exists, 404 if a source is missing</td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/objects/copy</code></td><td>Copy one object <code>{`{ source, destination }`}</code> (404 missing source, 409 existing destination)</td></tr>
          <tr><td>POST</td><td><code>/buckets/:bucket/objects/rename</code></td><td>Rename one object <code>{`{ source, destination }`}</code></td></tr>
          <tr><td>DELETE</td><td><code>/buckets/:bucket/objects</code></td><td>Delete <code>{`{ paths }`}</code>; the count is of objects that existed</td></tr>
        </tbody>
      </table>

      {/* ── S3 access keys ──────────────────────────── */}
      <h2 id="s3-access-keys">S3 access keys</h2>
      <p>
        A server that already speaks S3 (an AWS SDK, <code>rclone</code>, a backup tool) can write to your
        project&apos;s buckets directly with an <strong>S3 access key</strong>: standard AWS Signature V4,
        path-style addressing, against <code>{`https://${storageHost}`}</code>. Each key reaches only this
        project&apos;s buckets, by exact name. When this server offers S3 keys, create one with{" "}
        <code>basefyio storage create-key</code>, the <code>create_s3_key</code> MCP tool or the REST
        route below. Managing keys needs your team&apos;s credentials permission.
      </p>
      <ul>
        <li>The secret is shown <strong>once</strong>, when the key is created. basefyio does not keep a copy; lost means revoke and create a new one.</li>
        <li>S3 clients use the <strong>physical bucket name</strong>, <code>bf-&lt;project prefix&gt;-&lt;bucket&gt;</code>; <code>basefyio storage status</code> lists them.</li>
        <li>Keys read, write, list and delete objects. They cannot create or delete buckets, change a bucket&apos;s visibility or list other buckets; do that through the API.</li>
        <li>Revoking a key stops it on its next request. A project can hold 5 keys at a time.</li>
      </ul>
      <p>
        <strong>Service-level credential.</strong> A key talks to the object store directly, so storage
        access rules, per-bucket size and file-type limits, the upload quota check and upload activity do
        not apply to it (stored bytes are still measured for billing). Treat it like the service key:
        servers only, never a browser or a mobile app. Projects that authorise storage with database
        policies cannot create keys.
      </p>
      <pre><code>{`import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'

const s3 = new S3Client({
  endpoint: 'https://${storageHost}',
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
})

await s3.send(new PutObjectCommand({
  Bucket: 'bf-acme-x1y2z3-invoices', // physical name from \`basefyio storage status\`
  Key: '2026/11/inv-1001.pdf',
  Body: pdfBuffer,
}))`}</code></pre>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>GET</td><td><code>/s3-keys/info</code></td><td>Endpoint, region, path-style, physical bucket names; whether keys are available (<code>secrets:read</code>)</td></tr>
          <tr><td>GET</td><td><code>/s3-keys</code></td><td>Keys: id, name, access key id, last four of the secret (<code>secrets:read</code>)</td></tr>
          <tr><td>POST</td><td><code>/s3-keys</code></td><td>Create <code>{`{ name }`}</code>; the answer holds <code>secretAccessKey</code>, once (<code>secrets:write</code>)</td></tr>
          <tr><td>DELETE</td><td><code>/s3-keys/:keyId</code></td><td>Revoke (<code>secrets:write</code>)</td></tr>
        </tbody>
      </table>
    </div>
  );
}
