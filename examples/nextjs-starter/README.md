# basefyio Next.js starter

A small Next.js (App Router) app that uses one basefyio project for sign-up and sign-in, a per-user
todo list (database with row-level security), file uploads (storage) and live refresh across tabs
(realtime).

## Run it

1. Create a project in the dashboard and copy its project id and **anon** key (Settings > API keys).
2. Open the SQL editor and run [`schema.sql`](./schema.sql). It creates the `todos` table with a
   policy so each user sees only their own rows.
3. Storage > create a **private** bucket named `uploads`.
4. Configure and start the app:

   ```bash
   cp .env.example .env.local   # fill in the project id and anon key
   npm install
   npm run dev                  # http://localhost:3000
   ```

## What it shows

| Feature | Where | SDK calls |
|---|---|---|
| Sign up / sign in / sign out | `app/page.tsx` | `auth.signUp`, `auth.signIn`, `auth.signOut`, `auth.onAuthStateChange` |
| Todos with RLS | `app/page.tsx`, `schema.sql` | `from('todos').select / insert / update / delete` |
| File upload and signed download link | `app/page.tsx` | `storage.from('uploads').upload / list / createSignedUrl` |
| Live refresh in other tabs | `app/page.tsx` | `realtime.channel(...).on('broadcast' / 'data_change')`, `send` |

## Notes

- Only the anon key is used in the browser. Never put a service key in a `NEXT_PUBLIC_` variable.
- Writes made with the SDK run as SQL and do not produce database change events, so the app also
  sends a small `todos-changed` broadcast after each write; other tabs reload when they receive it.
  Writes made through the REST API do produce `data_change` events once realtime is on for the table.
- Realtime needs a browser (or Node 22+ with an `EventSource`).
- Self-hosting? Set `NEXT_PUBLIC_BASEFYIO_API_URL` to your API address.
- Requires `basefyio-js` 2.9 or newer.
