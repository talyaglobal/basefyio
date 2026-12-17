// Scheduled job: deletes rows older than a number of days from one table. Run it from a schedule, for example
//   basefyio functions schedule add scheduled-cleanup "15 3 * * *" --timezone Europe/Istanbul --retries 2 \
//     --payload '{"table":"sessions","column":"created_at","olderThanDays":30}'
// Deploy:   basefyio functions deploy scheduled-cleanup
// A schedule calls the function with POST, the payload as the JSON body, the header x-bf-trigger: cron and the
// project's service key. Anyone else is refused, so a project key alone cannot start a clean-up.
const NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    const service = env.BASEFYIO_SERVICE_ROLE_KEY;
    const fromSchedule = req.headers.get('x-bf-trigger') === 'cron';
    if (!fromSchedule && req.headers.get('apikey') !== service) return Response.json({ error: 'schedule_only' }, { status: 403 });

    const { table, column = 'created_at', olderThanDays = 30 } = await req.json().catch(() => ({}));
    if (typeof table !== 'string' || !NAME.test(table) || typeof column !== 'string' || !NAME.test(column)) {
      return Response.json({ error: 'table_and_column_required' }, { status: 400 });
    }
    const days = Number(olderThanDays);
    if (!Number.isFinite(days) || days < 1) return Response.json({ error: 'older_than_days_invalid' }, { status: 400 });

    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const res = await fetch(`${env.BASEFYIO_URL}/api/rest/v1/${table}?${column}=lt.${encodeURIComponent(cutoff)}`, {
      method: 'DELETE',
      headers: { apikey: service, authorization: `Bearer ${service}`, prefer: 'count=exact' },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      // A failed run is retried when the schedule has retries; the error text shows in the schedule's last run.
      console.error(`clean-up of ${table} failed: ${res.status} ${json?.message ?? ''}`);
      return Response.json({ error: 'delete_failed', status: res.status }, { status: 502 });
    }
    console.log(`clean-up of ${table}: ${json?.count ?? 'some'} rows older than ${cutoff} deleted`);
    return Response.json({ table, cutoff, deleted: json?.count ?? null, trigger: fromSchedule ? 'cron' : 'manual' });
  },
};
