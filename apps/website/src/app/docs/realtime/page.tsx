import type { Metadata } from "next";
import Link from "next/link";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { docsPath } from "@/lib/public-hosts";

const pageDescription =
  "Subscribe to live INSERT/UPDATE/DELETE events on your basefyio tables and collections with the SDK or plain EventSource.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/realtime", {
    title: "Realtime",
    description: pageDescription,
    openGraph: { title: "Realtime | basefyio Docs", description: pageDescription },
  });
}

export default function RealtimeDocs() {
  return (
    <div>
      <h1>Realtime</h1>
      <p>
        Subscribe to live data changes — every INSERT, UPDATE, and DELETE on an enabled table or
        collection is pushed to connected clients the moment it happens. No polling.
      </p>

      <h2>1. Enable realtime per table</h2>
      <p>
        Nothing broadcasts by default. Open your project&apos;s <strong>Realtime</strong> page (left menu){" "}
        and switch on the tables or collections your app should broadcast. This is an explicit
        opt-in: change events carry full row data. On a table with row-level security, every
        subscriber is checked as its own role: an <code>anon</code> or <code>authenticated</code>{" "}
        subscriber only receives the changes its SELECT policies allow. A DELETE is checked the
        same way: the deleted row is evaluated against the table&apos;s SELECT policies for each
        subscriber, and only a subscriber that could read it receives the event, with the whole
        deleted row. The service key receives every change. A table with row-level
        security but no primary key cannot be checked, so its changes reach the service key only. A
        table without row-level security broadcasts to every subscriber holding a project API key.
        Self-hosting: the <code>REALTIME_RLS_FILTER</code> setting on the API decides who is checked
        (<code>all</code>, the default, checks every subscriber including the anon key;{" "}
        <code>jwt</code> checks only subscribers that send an access token; <code>off</code> turns the check off). Changes made
        in the SQL editor or by raw SQL from outside the platform are not broadcast; use the REST
        API, the SDK or the table editor.
      </p>

      <h2>2. Subscribe with the SDK</h2>
      <pre><code>{`import { createClient } from 'basefyio-js';

const bf = createClient({ apiUrl, projectId, apiKey });

const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => {
    console.log('new order:', change.new);
  },
);

// NoSQL collections work the same way:
bf.realtime.subscribe({ collection: 'messages' }, (change) => {
  console.log(change.type, change.new ?? change.old);
});

// Stop listening:
sub.unsubscribe();`}</code></pre>
      <p>
        <code>event</code> filters by change type (<code>INSERT</code>, <code>UPDATE</code>,{" "}
        <code>DELETE</code>, or <code>*</code> for all — the default). Omit{" "}
        <code>table</code>/<code>collection</code> to receive every enabled entity&apos;s events.
        The SDK reconnects automatically with exponential backoff.
      </p>
      <p>
        <code>filter</code> narrows a subscription on the server, so only matching rows are sent:{" "}
        <code>{`bf.realtime.subscribe({ table: 'notifications', filter: 'user_id=eq.42' }, cb)`}</code>.
        Operators are <code>eq</code>, <code>neq</code> and <code>in.(a,b)</code>; pass an array for
        several filters (all must match, at most four). On the wire it is the repeatable{" "}
        <code>filter</code> query parameter of the stream. A collection document matches on its
        field inside <code>data</code>. Filters only narrow: row-level security still decides
        what each subscriber may see.
      </p>

      <h2>Change payload</h2>
      <pre><code>{`{
  "eventId": "9b2f…",
  "type": "UPDATE",            // INSERT | UPDATE | DELETE
  "kind": "table",             // table | collection
  "entity": "orders",
  "new": { "id": 42, "status": "paid", … },   // null on DELETE
  "old": { "id": 42 },                         // UPDATE: the primary key; DELETE: the whole row; null on INSERT
  "commitTimestamp": "2026-06-12T15:04:05.000Z",
  "upsert": true               // only on an INSERT written as an upsert (merge on conflict)
}`}</code></pre>
      <p>
        <code>old</code> on an <code>UPDATE</code> carries only the primary key, never the previous
        values; on a <code>DELETE</code> it is the whole deleted row. Events are published by the
        platform when it writes the change, not read from the write-ahead log, so a table&apos;s{" "}
        <code>REPLICA IDENTITY</code> setting does not change them. A <code>bigint</code> value
        written through the REST API arrives as a JSON number; one written in the dashboard&apos;s
        Table editor can arrive as a string (<code>&quot;1001&quot;</code>), so compare ids with{" "}
        <code>String(id)</code> or parse them.
      </p>

      <h2>Plain EventSource (no SDK)</h2>
      <pre><code>{`const url = 'https://api.basefyio.com/api/realtime/v1/stream'
  + '?apikey=YOUR_ANON_KEY'
  + '&channels=table:orders,collection:messages';

const es = new EventSource(url);
es.addEventListener('data_change', (e) => {
  const change = JSON.parse(e.data);
  console.log(change.type, change.entity, change.new);
});`}</code></pre>
      <p>
        The API key travels as a query parameter because EventSource cannot set headers, so use
        the anon key here: a service-role key is rejected in the query string (401) and can only be
        sent in the <code>apikey</code> header, which plain EventSource cannot do. A{" "}
        <code>ping</code> event arrives every 25 seconds to keep the connection alive.
      </p>

      <h2>Signed-in users: stream tickets and token expiry</h2>
      <p>
        To subscribe as a signed-in user without putting the access token in a URL (URLs end up in
        proxy logs and browser history), exchange it for a ticket first:
      </p>
      <pre><code>{`const { ticket } = await fetch('https://api.basefyio.com/api/realtime/v1/ticket', {
  method: 'POST',
  headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + accessToken },
}).then((r) => r.json());

const es = new EventSource(
  'https://api.basefyio.com/api/realtime/v1/stream?apikey=' + ANON_KEY
  + '&channels=table:notifications&ticket=' + ticket,
);`}</code></pre>
      <p>
        A ticket works once and only for 60 seconds; get a new one for every connection.{" "}
        <code>?access_token=</code> still works. The SDK uses tickets on its EventSource transport
        and sends the token as a header on its fetch transport.
      </p>
      <p>
        A stream opened with a user&apos;s token ends when that token expires: the last frame is{" "}
        <code>token_expired</code>, and reconnecting needs a fresh token (an expired one is refused
        with <code>401</code>). The <code>ready</code> frame tells you when, as{" "}
        <code>expiresAt</code>. The SDK reconnects with the refreshed token on its own.
      </p>

      <h2>Channels, warnings and resuming</h2>
      <ul>
        <li>
          <code>channels</code> must be <code>table:&lt;name&gt;</code>,{" "}
          <code>collection:&lt;name&gt;</code> or <code>broadcast:&lt;name&gt;</code>. Anything else
          returns <code>400</code> naming the bad entry; it is no longer read as &quot;every
          table&quot;.
        </li>
        <li>
          A table or collection whose realtime is not enabled (or that does not exist) is accepted:
          the <code>ready</code> event lists it under <code>inactive</code> and a{" "}
          <code>warning</code> event is sent. Add <code>&amp;strict=true</code> to get a{" "}
          <code>404</code> instead.
        </li>
        <li>
          When the project&apos;s Data API is turned off, a stream with a <code>table:</code> or{" "}
          <code>collection:</code> channel, or with no <code>channels</code>, returns{" "}
          <code>403</code> with code <code>DATA_API_DISABLED</code> for every key, the service key
          included. Streams whose channels are all <code>broadcast:</code> channels keep working.
        </li>
        <li>
          Data changes and broadcasts carry an SSE <code>id:</code>. After a dropped connection the
          browser&apos;s EventSource reconnects with <code>Last-Event-ID</code> and receives what it
          missed (kept for about two minutes, up to 500 events per project); other clients can send{" "}
          <code>last_event_id</code> as a query parameter. If the id is too old you get a{" "}
          <code>warning</code> with code <code>replay_gap</code>: reload what you show.
        </li>
      </ul>

      <h2>What triggers events</h2>
      <ul>
        <li>REST API writes (<code>POST/PATCH/DELETE /api/rest/v1/&#123;table&#125;</code>)</li>
        <li>SDK writes (<code>bf.from(...)</code> inserts, updates, upserts and deletes)</li>
        <li>Dashboard table editor and collection document edits</li>
        <li>
          Collection REST writes (<code>POST/PATCH/PUT/DELETE /api/rest/v1/collections/&#123;name&#125;</code>);
          an insert answers <code>&#123; count, ids &#125;</code> with the new documents&apos; ids
        </li>
        <li>
          A single <code>INSERT</code>, <code>UPDATE</code> or <code>DELETE</code> sent through the SQL
          API (<code>bf.sql()</code>, the SQL editor) that ends in <code>RETURNING</code>: one event per
          returned row
        </li>
      </ul>
      <p>
        Events are produced at the API layer from the rows a write returns, not from the write-ahead
        log. SQL without <code>RETURNING</code>, a multi-statement script, a <code>WITH … INSERT</code>,
        a table outside the <code>public</code> schema, and writes from an external SQL client
        (psql, an ORM over the connection string, a trigger) do <strong>not</strong> broadcast. Add{" "}
        <code>RETURNING *</code> to a hand-written write that should reach subscribers. Rows written
        by a database trigger or function are not broadcast either. An upsert is reported as{" "}
        <code>INSERT</code> with <code>upsert: true</code>: the row may already exist, so replace it
        by primary key instead of appending it.
      </p>

      <h2>Presence</h2>
      <p>
        Add <code>presence=&lt;key&gt;</code> to the stream (or <code>presence=auto</code> with a
        signed-in user, which uses the user&apos;s id) to join each channel of the stream as a
        member; <code>presence_meta</code> is a JSON object of at most 1 KB shown to the others. The
        key matches <code>^[A-Za-z0-9_.:@-]&#123;1,128&#125;$</code> and presence needs explicit{" "}
        <code>channels</code>. Everyone on the channel receives <code>presence</code> events:{" "}
        <code>join</code> and <code>leave</code> (<code>&#123; type, channel, key, meta, at &#125;</code>),
        and the joiner alone a <code>sync</code> with <code>members</code>. A member whose
        heartbeats stop leaves after about 90 seconds.
      </p>
      <p>
        The key is chosen by the client, so it proves nothing. For a signed-in member the server
        adds <code>verified_user_id</code> to its <code>meta</code> (and removes one a client sent
        itself): identify users by that field, never by the key.
      </p>

      <h2>Broadcast</h2>
      <pre><code>{`POST /api/realtime/v1/broadcast
apikey: YOUR_ANON_KEY
Authorization: Bearer <access token>     (optional)

{ "channel": "room-1", "event": "cursor", "payload": { "x": 1 }, "from": "<your subscriptionId>" }`}</code></pre>
      <p>
        Every subscriber of <code>broadcast:room-1</code> receives a <code>broadcast</code> event{" "}
        <code>&#123; eventId, channel, event, payload, sender: &#123; role, sub? &#125;, sentAt &#125;</code>;{" "}
        <code>sender.sub</code> is the signed-in sender&apos;s user id (absent for an anon-key
        sender). <code>from</code> keeps your own connection from receiving it. The channel name
        matches <code>^[A-Za-z0-9_.:-]&#123;1,128&#125;$</code>, the event name{" "}
        <code>^[A-Za-z0-9_.:-]&#123;1,64&#125;$</code>, and the payload is at most 64 KB (
        <code>413</code> above). Rate limits: 600 per minute per sender, 6000 per minute per project (
        <code>429</code>). Nothing is stored. Anyone holding the anon key can send to and listen on a
        broadcast channel: do not put private data on it.
      </p>
      <p>
        With the SDK:{" "}
        <code>{`bf.realtime.channel('room-1', { presenceKey: 'auto' }).on('broadcast', { event: 'cursor' }, cb)`}</code>,
        then <code>await room.subscribe()</code> and{" "}
        <code>{`room.send({ event: 'cursor', payload })`}</code>.
      </p>

      <h2>Node.js</h2>
      <p>
        Node has no global <code>EventSource</code> (not even Node 24). The SDK detects this and
        reads the stream with <code>fetch</code> instead, so <code>bf.realtime.subscribe()</code>{" "}
        works on Node 18+ with no polyfill. Only the plain-EventSource route above needs one
        (e.g. the <code>eventsource</code> package assigned to <code>globalThis.EventSource</code>).
      </p>

      <hr />
      <p>
        See the <Link href={docsPath("/docs/sdk")}>SDK reference</Link> for the full client API.
      </p>
    </div>
  );
}
