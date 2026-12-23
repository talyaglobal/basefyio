import { Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * Docs search for the MCP server. The website publishes its search index (one record per page section) at
 * /api/docs-search; the docs' own search box reads the same file. It is fetched when first needed, kept for ten
 * minutes, and an older copy is used when a refresh fails. Nothing about the caller is sent: the request is the
 * same for everyone and the matching happens here.
 */

export const DEFAULT_DOCS_URL = 'https://docs.basefyio.com';
const TTL_MS = 10 * 60_000;
const RETRY_MS = 30_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_INDEX_BYTES = 8 * 1024 * 1024;

interface DocsRecord {
  href: string;
  anchor?: string;
  page: string;
  title: string;
  text: string;
  keywords?: string;
}

export interface DocsHit {
  page: string;
  title: string;
  url: string;
  /** The whole page as Markdown. */
  markdownUrl: string;
  text: string;
}

const isRecord = (r: any): r is DocsRecord =>
  !!r && [r.href, r.page, r.title, r.text].every((v) => typeof v === 'string') && r.href.startsWith('/docs');

export class DocsSearch {
  private readonly logger = new Logger(DocsSearch.name);
  private readonly base: string;
  private records: DocsRecord[] | null = null;
  private refreshAt = 0;
  private loading: Promise<DocsRecord[]> | null = null;

  constructor(base: string = process.env.DOCS_URL || DEFAULT_DOCS_URL, private readonly fetcher: typeof fetch = fetch) {
    this.base = base.replace(/\/+$/, '');
  }

  async search(query: string, limit: number): Promise<DocsHit[]> {
    return rank(await this.index(), query)
      .slice(0, limit)
      .map((r) => {
        const path = this.path(r.href);
        const page = path === '/' || path === '/docs' ? `${path.replace(/\/$/, '')}/index` : path;
        return {
          page: r.page,
          title: r.title,
          url: `${this.base}${path}${r.anchor ? `#${r.anchor}` : ''}`,
          markdownUrl: `${this.base}${page}.md`,
          text: r.text,
        };
      });
  }

  /** On a docs.* host the pages sit at the root; elsewhere under /docs. */
  private path(href: string): string {
    if (!/^https?:\/\/docs\./i.test(this.base)) return href;
    return href.slice('/docs'.length) || '/';
  }

  private async index(): Promise<DocsRecord[]> {
    if (this.records && Date.now() < this.refreshAt) return this.records;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async load(): Promise<DocsRecord[]> {
    try {
      const res = await this.fetcher(`${this.base}/api/docs-search`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_INDEX_BYTES) throw new Error('index too large');
      const records = (JSON.parse(text)?.records ?? []).filter(isRecord);
      if (!records.length) throw new Error('empty index');
      this.records = records;
      this.refreshAt = Date.now() + TTL_MS;
      return records;
    } catch (err: any) {
      this.logger.warn(`Docs index not loaded from ${this.base}: ${err?.message ?? err}`);
      if (!this.records) {
        throw new ServiceUnavailableException(`The docs search is not reachable right now. The documentation is at ${this.base}.`);
      }
      this.refreshAt = Date.now() + RETRY_MS;
      return this.records;
    }
  }
}

/**
 * Sections by how well they match. An agent asks in sentences, so a section need not hold every word: those that
 * hold more of them come first, then those that hold them in the heading, page name or keywords.
 */
export function rank(records: DocsRecord[], query: string): DocsRecord[] {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])];
  const long = words.filter((w) => w.length > 2 && !STOP_WORDS.has(w));
  const terms = long.length ? long : words;
  return records
    .map((record) => {
      const title = record.title.toLowerCase();
      const page = record.page.toLowerCase();
      const keywords = (record.keywords ?? '').toLowerCase();
      const text = record.text.toLowerCase();
      let matched = 0;
      let score = 0;
      for (const t of terms) {
        const s = (title.includes(t) ? 12 : 0) + (page.includes(t) ? 6 : 0) + (keywords.includes(t) ? 4 : 0) + (text.includes(t) ? 1 : 0);
        if (s) matched++;
        score += s;
      }
      return { record, matched, score };
    })
    .filter((h) => h.matched > 0)
    .sort((a, b) => b.matched - a.matched || b.score - a.score)
    .map((h) => h.record);
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'how', 'can', 'does', 'with', 'from', 'what', 'when', 'you', 'are', 'use', 'into', 'that', 'this']);
