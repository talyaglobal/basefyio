/** Pages of 100 read at most, so one very large account cannot hold a request open. */
const MAX_PAGES = 10;

/**
 * Every branch of a repository; `getPage` answers one page of 100. When a later page cannot be
 * read, the branches read so far are kept: a shorter list is better than none.
 */
export async function allGitHubBranches(
  getPage: (page: number) => Promise<any[] | null | undefined>,
): Promise<{ name: string; protected: boolean }[]> {
  const out: { name: string; protected: boolean }[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    let data: any[] | null | undefined;
    try {
      data = await getPage(page);
    } catch (err) {
      if (page === 1) throw err;
      break;
    }
    if (!Array.isArray(data)) break;
    out.push(...data.map((b) => ({ name: b.name, protected: b.protected || false })));
    if (data.length < 100) break;
  }
  return out;
}

/**
 * Every Vercel project; `getPage` gets the extra query parameters of the page. `pagination.next` is
 * either a timestamp (sent back as `until`) or a continuation token (sent back as `from`). A page
 * that brings nothing new ends the walk.
 */
export async function allVercelProjects(getPage: (params: Record<string, string>) => Promise<any>): Promise<any[]> {
  const byId = new Map<string, any>();
  let params: Record<string, string> = {};
  for (let page = 1; page <= MAX_PAGES; page++) {
    let data: any;
    try {
      data = await getPage(params);
    } catch (err) {
      if (page === 1) throw err;
      break;
    }
    const before = byId.size;
    for (const p of data?.projects ?? []) if (!byId.has(p.id)) byId.set(p.id, p);
    const next = data?.pagination?.next;
    if (!next || byId.size === before) break;
    params = /^\d+$/.test(String(next)) ? { until: String(next) } : { from: String(next) };
  }
  return [...byId.values()];
}

/**
 * GitHub answers 403 both for a token it refuses and for one that has used up its requests; only
 * the headers and the message tell them apart. A connection that is only limited still works.
 */
export function isProviderRateLimit(err: any): boolean {
  const res = err?.response;
  if (res?.status === 429) return true;
  if (res?.status !== 403) return false;
  const header = (name: string) => res.headers?.[name];
  return (
    String(header('x-ratelimit-remaining') ?? '') === '0' ||
    header('retry-after') !== undefined ||
    /rate limit/i.test(String(res.data?.message ?? ''))
  );
}
