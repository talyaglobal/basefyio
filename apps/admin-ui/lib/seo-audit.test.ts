import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeHtmlEntities, extractTitle, runSeoAudit } from './seo-audit';

describe('decodeHtmlEntities', () => {
  it('decodes the named entities', () => {
    expect(decodeHtmlEntities('Fish &amp; Chips')).toBe('Fish & Chips');
    expect(decodeHtmlEntities('&lt;b&gt; &quot;hi&quot; &apos;x&apos;')).toBe('<b> "hi" \'x\'');
  });

  it('decodes decimal and hex numeric references', () => {
    expect(decodeHtmlEntities('It&#39;s')).toBe("It's");
    expect(decodeHtmlEntities('It&#x27;s')).toBe("It's");
    expect(decodeHtmlEntities('A &#8212; B')).toBe('A — B');
    expect(decodeHtmlEntities('&#X1F600;')).toBe('\u{1F600}');
  });

  it('decodes once, not recursively', () => {
    expect(decodeHtmlEntities('&amp;lt;')).toBe('&lt;');
    expect(decodeHtmlEntities('&amp;amp;')).toBe('&amp;');
  });

  it('leaves unknown and invalid references as written', () => {
    expect(decodeHtmlEntities('&bogus; &#0; &#xD800; &#99999999; a & b')).toBe('&bogus; &#0; &#xD800; &#99999999; a & b');
  });
});

describe('extractTitle', () => {
  it('decodes entities and collapses whitespace', () => {
    expect(extractTitle('<head><title>\n  Pricing &amp;   Plans &#8212; basefyio </title></head>')).toBe(
      'Pricing & Plans — basefyio',
    );
  });

  it('is empty without a title', () => {
    expect(extractTitle('<html><body>x</body></html>')).toBe('');
  });
});

describe('runSeoAudit on decoded titles', () => {
  afterEach(() => vi.unstubAllGlobals());

  const pageWith = (title: string) =>
    `<html><head><title>${title}</title><link rel="canonical" href="x"><script type="application/ld+json">{}</script></head>` +
    `<body><h1>H</h1>${'word '.repeat(200)}</body></html>`;

  function stubSite(pages: Record<string, string>) {
    const base = 'https://site.test';
    const routes: Record<string, string> = {
      '/robots.txt': 'Sitemap: x\nGPTBot OAI-SearchBot ClaudeBot PerplexityBot Google-Extended',
      '/llms.txt': 'ok',
      '/sitemap.xml': `<urlset>${Object.keys(pages)
        .map((p) => `<url><loc>${base}${p}</loc></url>`)
        .join('')}</urlset>`,
    };
    for (const [path, html] of Object.entries(pages)) routes[path] = html;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        const body = routes[path];
        return new Response(body ?? '', { status: body === undefined ? 404 : 200 });
      }),
    );
    return base;
  }

  it('counts the length of the decoded title, not the entity source', async () => {
    // The raw HTML is over 60 characters (each &amp; is 5), the decoded title is not.
    const title = `${'a'.repeat(45)} &amp; ${'b'.repeat(4)} &amp; c`; // decoded: 45 + 3 + 4 + 3 + 1 = 56
    const base = stubSite({ '/p': pageWith(title) });
    const result = await runSeoAudit(base);
    expect(result.findings.find((f) => f.id.startsWith('title-long'))).toBeUndefined();
  });

  it('reports a long decoded title with the decoded text as evidence', async () => {
    const title = `${'a'.repeat(58)} &amp; b`; // decoded 62
    const base = stubSite({ '/p': pageWith(title) });
    const result = await runSeoAudit(base);
    const finding = result.findings.find((f) => f.id.startsWith('title-long'));
    expect(finding?.issue).toContain('62 characters');
    expect(finding?.evidence).toBe(`${'a'.repeat(58)} & b`);
  });

  it('treats an entity and its plain form as the same duplicate title', async () => {
    const base = stubSite({ '/a': pageWith('Plans &amp; Pricing'), '/b': pageWith('Plans & Pricing') });
    const result = await runSeoAudit(base);
    const dup = result.findings.find((f) => f.id.startsWith('dup-title'));
    expect(dup?.evidence).toContain('"Plans & Pricing" on 2 pages');
  });
});
