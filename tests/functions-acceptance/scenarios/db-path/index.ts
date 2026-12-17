// Direct database path (Stage 17): a Postgres driver reaches the project's own database with BASEFYIO_DB_URL.
//   ?q=who     session and current role, superuser flag
//   ?q=escape  SET ROLE service_role (refused for access "rls")
//   ?q=other   the same credentials against another database (refused by the egress proxy)
//   ?q=user    another user name with the same password (refused by the egress proxy)
//   ?q=log     writes the connection URL to the log (the runtime redacts the password)
import postgres from 'npm:postgres@3.4.5';

const err = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 200);

export default {
  async fetch(req: Request) {
    const q = new URL(req.url).searchParams.get('q') ?? 'who';
    const url = Deno.env.get('BASEFYIO_DB_URL');
    if (!url) return Response.json({ outcome: 'no-url' });
    if (q === 'log') {
      console.log(`db-path-marker ${url}`);
      return Response.json({ outcome: 'logged' });
    }
    const u = new URL(url);
    if (q === 'other') u.pathname = '/postgres';
    if (q === 'user') u.username = 'postgres';
    const sql = postgres(u.toString(), { max: 1, prepare: false, connect_timeout: 8, idle_timeout: 1 });
    try {
      if (q === 'escape') {
        try {
          await sql.begin(async (tx) => {
            await tx`SET LOCAL ROLE service_role`;
          });
          return Response.json({ outcome: 'escaped' });
        } catch (e) {
          return Response.json({ outcome: 'refused', error: err(e) });
        }
      }
      const [row] = await sql`SELECT session_user AS session, current_user AS role, (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) AS super`;
      return Response.json({ outcome: 'ok', ...row });
    } catch (e) {
      return Response.json({ outcome: 'error', error: err(e) });
    } finally {
      await sql.end({ timeout: 1 }).catch(() => {});
    }
  },
};
