// Account deletion requested from inside the app: removes the caller's rows, their files and their sign-in account.
// Deploy:   basefyio functions deploy account-deletion --auth user      (only a signed-in user can call it, for themselves)
// Secrets:  ACCOUNT_TABLES    the rows to delete, as table:column pairs that hold the user id, e.g.
//                             "todos:user_id,profiles:id"  (children first when foreign keys need that order)
//           ACCOUNT_BUCKETS   optional, buckets whose "<user id>/" folder belongs to the user, e.g. "avatars,uploads"
// Call:     POST with an empty body. The user is taken from the caller's access token, never from the body.
const NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    const api = `${env.BASEFYIO_URL}/api`;
    const service = { apikey: env.BASEFYIO_SERVICE_ROLE_KEY, authorization: `Bearer ${env.BASEFYIO_SERVICE_ROLE_KEY}` };

    // 1. Who is calling: ask the project's auth with the caller's own token.
    const me = await fetch(`${api}/rest/v1/auth/me`, { headers: { apikey: env.BASEFYIO_ANON_KEY, authorization: req.headers.get('authorization') ?? '' } });
    const user = await me.json().catch(() => ({}));
    const userId: string | undefined = user?.id ?? user?.user?.id;
    if (!me.ok || !userId) return Response.json({ error: 'not_signed_in' }, { status: 401 });

    // 2. Rows, with the service key (row-level rules would hide rows the user cannot see but still owns).
    for (const pair of (env.ACCOUNT_TABLES ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
      const [table, column] = pair.split(':');
      if (!NAME.test(table ?? '') || !NAME.test(column ?? '')) return Response.json({ error: 'bad_account_tables', pair }, { status: 500 });
      const res = await fetch(`${api}/rest/v1/${table}?${column}=eq.${encodeURIComponent(userId)}`, { method: 'DELETE', headers: service });
      if (!res.ok) return Response.json({ error: 'rows_not_deleted', table, status: res.status }, { status: 502 });
    }

    // 3. Files under "<user id>/" in each bucket, a page of 100 at a time.
    for (const bucket of (env.ACCOUNT_BUCKETS ?? '').split(',').map((b) => b.trim()).filter(Boolean)) {
      for (;;) {
        const list = await fetch(`${api}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
          method: 'POST',
          headers: { ...service, 'content-type': 'application/json' },
          body: JSON.stringify({ prefix: `${userId}/`, limit: 100 }),
        });
        const files: Array<{ name: string }> = list.ok ? await list.json() : [];
        if (!list.ok) return Response.json({ error: 'files_not_listed', bucket, status: list.status }, { status: 502 });
        if (files.length === 0) break;
        const del = await fetch(`${api}/storage/v1/object/${encodeURIComponent(bucket)}`, {
          method: 'DELETE',
          headers: { ...service, 'content-type': 'application/json' },
          body: JSON.stringify({ prefixes: files.map((f) => `${userId}/${f.name}`) }),
        });
        if (!del.ok) return Response.json({ error: 'files_not_deleted', bucket, status: del.status }, { status: 502 });
      }
    }

    // 4. The sign-in account last, so a failure above can be retried by the same signed-in user.
    const gone = await fetch(`${api}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE', headers: service });
    if (!gone.ok) return Response.json({ error: 'account_not_deleted', status: gone.status }, { status: 502 });
    console.log(`account ${userId} deleted`);
    return Response.json({ deleted: true });
  },
};
