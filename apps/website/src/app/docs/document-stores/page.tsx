import type { Metadata } from "next";
import Link from "next/link";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/document-stores", {
    title: "Collections vs Entities",
    description:
      "basefyio has two document stores: NoSQL collections in your project's database and Data Engine entities. What each one is, how they differ, and which one to pick.",
  });
}

export default function DocumentStoresDocs() {
  return (
    <div>
      <h1>Collections vs Entities</h1>
      <p>
        A basefyio project can store JSON documents in two places. They are separate systems with separate
        APIs, and they do not share data: a document written to one is never visible in the other.
      </p>
      <ul>
        <li>
          <strong>NoSQL collections</strong> are JSONB tables in your project&apos;s own database (schema{" "}
          <code>nosql</code>). The dashboard&apos;s <em>New → NoSQL Collection</em> creates one.
        </li>
        <li>
          <strong>Data Engine entities</strong> live in the platform&apos;s document store and carry a declared
          field list. The dashboard&apos;s <em>New → Entity</em> creates one. See{" "}
          <Link href="/docs/data-engine">Data Engine</Link>.
        </li>
      </ul>

      <h2>Which one should I use?</h2>
      <ul>
        <li>
          <strong>Pick a collection</strong> when a browser or mobile app reads and writes the documents
          directly with the anon key, protected by row-level security policies, or when you want the
          documents in realtime, in database backups and branches, or next to your SQL tables.
        </li>
        <li>
          <strong>Pick an entity</strong> for server-side records that need a schema checked on every write,
          versions with <code>If-Match</code>, soft delete and restore, or vector search next to the record.
          Entities need the service key, so call them from your backend, never from a browser.
        </li>
      </ul>

      <h2>Side by side</h2>
      <table>
        <thead>
          <tr><th></th><th>NoSQL collection</th><th>Data Engine entity</th></tr>
        </thead>
        <tbody>
          <tr><td>Where it is stored</td><td>A JSONB table in your project&apos;s database</td><td>The platform document store</td></tr>
          <tr><td>Public API</td><td><code>/api/rest/v1/collections/:collection</code></td><td><code>/api/v1/projects/:projectId/data/:entity</code></td></tr>
          <tr><td>Create / drop</td><td><code>/api/projects/:projectId/collections</code></td><td><code>/api/v1/projects/:projectId/entities</code></td></tr>
          <tr><td>Keys</td><td>Anon key (with policies), user token, service key</td><td>Service key or dashboard session only</td></tr>
          <tr><td>Access control</td><td>Row-level security policies per role</td><td>Project-level: whoever holds the service key</td></tr>
          <tr><td>Schema</td><td>Schema-free</td><td>Declared fields, validated on every write</td></tr>
          <tr><td>Document id</td><td>UUID in <code>id</code>; your fields under <code>data</code></td><td><code>_id</code>; your fields at the top level next to the <code>_</code> envelope</td></tr>
          <tr><td>Versions</td><td>No</td><td><code>_version</code>, <code>ETag</code>, <code>If-Match</code> (409 on a stale write)</td></tr>
          <tr><td>Delete</td><td>Permanent</td><td>Soft delete with restore; <code>?purge=true</code> for permanent</td></tr>
          <tr><td>Filters</td><td><code>$eq $ne $gt $gte $lt $lte $in $nin $contains $exists $regex $iregex $like $ilike $all $elemMatch $and $or</code></td><td><code>$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike $and $or $not</code></td></tr>
          <tr><td>Projection</td><td><code>project={`{"title":1}`}</code></td><td><code>fields=title,address.city</code></td></tr>
          <tr><td>Count</td><td><code>GET …/collections/:name/count</code></td><td><code>GET …/data/:entity/count</code></td></tr>
          <tr><td>Bulk write</td><td><code>POST</code> an array of documents</td><td><code>POST …/data/:entity/bulk</code> (1 to 500), <code>POST …/bulk-delete</code></td></tr>
          <tr><td>Page size</td><td>Default 50, at most 1000</td><td>At most 1000; <code>cursor</code> or <code>offset</code></td></tr>
          <tr><td>Realtime</td><td>Yes, <code>collection:&lt;name&gt;</code></td><td>No (outbox events only)</td></tr>
          <tr><td>Vector search</td><td>No</td><td>Yes (MongoDB store)</td></tr>
          <tr><td>Backups</td><td>With the project database (see <Link href="/docs/backups">Backups &amp; PITR</Link>)</td><td>Nightly document-store backup, kept 14 days, restore on request</td></tr>
          <tr><td>SDK</td><td><code>bf.collection(&apos;posts&apos;)</code></td><td><code>bf.data.collection(&apos;patients&apos;)</code></td></tr>
        </tbody>
      </table>

      <h2>Common mistakes</h2>
      <ul>
        <li>
          Calling the Data Engine API with a collection&apos;s name answers <code>404 Entity "…" is not registered</code>:
          a collection is not an entity. Use <code>/api/rest/v1/collections</code> for it.
        </li>
        <li>
          Calling the Data Engine API with the anon key answers <code>403</code> on every route except{" "}
          <code>data-engine/health</code>. Entities are for your backend.
        </li>
        <li>
          <code>PATCH</code> on an entity merges top-level fields only: sending <code>{`{ "address": { "city": "Izmir" } }`}</code>{" "}
          replaces the whole <code>address</code> object.
        </li>
        <li>
          A collection created from release 5.4.6 on refuses document keys that contain a dot or start with{" "}
          <code>$</code> (<code>{`{ "a.b": 1 }`}</code>, <code>{`{ "$x": 1 }`}</code>), at any depth, with{" "}
          <code>400 invalid_document_key</code>: filters, sort and indexes read such a key as a path or an
          operator and could never reach it. Collections created before keep accepting them.
        </li>
      </ul>

      <h2>Moving documents from one to the other</h2>
      <p>
        There is no built-in move between the two stores. To move documents, read them page by page from the
        source (<code>limit</code> up to 1000) and write them to the target: a collection takes an array in one{" "}
        <code>POST</code>, an entity takes up to 500 documents per <code>POST …/data/:entity/bulk</code>. Create
        the entity&apos;s fields first so every document is validated on the way in.
      </p>

      <h2>Reference</h2>
      <ul>
        <li><Link href="/docs/data-engine">Data Engine</Link>: entities, records, vectors, queries.</li>
        <li>
          <a href="https://github.com/talyaglobal/basefyio/blob/main/docs/reference/collections-api.md">Collections API reference</a>:
          every collection route, filter operator and error.
        </li>
        <li><Link href="/docs/security">Security &amp; RLS</Link>: writing policies for collections.</li>
      </ul>
    </div>
  );
}
