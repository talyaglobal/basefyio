import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createRateLimiter, formatViolation, parseCspReports, readCapped } from '../csp-report';

describe('parseCspReports', () => {
  it('reads the application/csp-report format and drops query strings', () => {
    const raw = JSON.stringify({
      'csp-report': {
        'document-uri': 'https://app.basefyio.com/dashboard/projects/abc?token=secret#x',
        'violated-directive': 'script-src-elem',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://evil.example/a.js?k=secret',
      },
    });
    expect(parseCspReports(raw)).toEqual([
      { directive: 'script-src-elem', blocked: 'https://evil.example/a.js', path: '/dashboard/projects/abc' },
    ]);
  });

  it('reads the application/reports+json format', () => {
    const raw = JSON.stringify([
      {
        type: 'csp-violation',
        body: { documentURL: 'https://app.basefyio.com/login?next=/x', effectiveDirective: 'img-src', blockedURL: 'inline' },
      },
      { type: 'deprecation', body: {} },
    ]);
    expect(parseCspReports(raw)).toEqual([{ directive: 'img-src', blocked: 'inline', path: '/login' }]);
  });

  it('keeps only the scheme of data: URLs and strips control characters', () => {
    const raw = JSON.stringify({
      'csp-report': { 'document-uri': '/x\nforged line', 'effective-directive': 'img-src', 'blocked-uri': 'data:image/png;base64,AAAA' },
    });
    const [v] = parseCspReports(raw);
    expect(v.blocked).toBe('data:');
    expect(v.path).not.toContain('\n');
  });

  it('never throws on garbage and caps the number of reports', () => {
    expect(parseCspReports('not json')).toEqual([]);
    expect(parseCspReports('null')).toEqual([]);
    expect(parseCspReports('{"csp-report":5}')).toEqual([]);
    const many = JSON.stringify(Array.from({ length: 50 }, () => ({ 'csp-report': { 'effective-directive': 'x-src' } })));
    expect(parseCspReports(many)).toHaveLength(5);
  });

  it('formats one short line', () => {
    expect(formatViolation({ directive: 'img-src', blocked: 'inline', path: '/a' })).toBe(
      '[csp-report] directive=img-src blocked=inline page=/a',
    );
  });
});

describe('createRateLimiter', () => {
  it('allows the limit per window and starts over after it', () => {
    let t = 1_000_000;
    const allow = createRateLimiter(3, 60_000, () => t);
    expect([allow(), allow(), allow(), allow()]).toEqual([true, true, true, false]);
    t += 60_000;
    expect(allow()).toBe(true);
  });
});

describe('readCapped', () => {
  const post = (body: string, headers: Record<string, string> = {}) => new Request('http://x/api/csp-report', { method: 'POST', body, headers });
  it('returns small bodies and null for large ones', async () => {
    expect(await readCapped(post('{"a":1}'))).toBe('{"a":1}');
    expect(await readCapped(post('x'.repeat(9000)))).toBeNull();
    expect(await readCapped(post('x'.repeat(100)), 50)).toBeNull();
  });
});

describe('response headers in next.config.js', () => {
  const config = createRequire(import.meta.url)('../../next.config.js');
  it('keeps the enforced policy unchanged and adds report-only plus Permissions-Policy on every path', async () => {
    const rules = await config.headers();
    const all = rules.find((r: any) => r.source === '/(.*)');
    const h = Object.fromEntries(all.headers.map((x: any) => [x.key, x.value]));
    expect(h['Content-Security-Policy']).toBe("frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
    expect(h['Content-Security-Policy-Report-Only']).toContain('report-uri /api/csp-report');
    expect(h['Content-Security-Policy-Report-Only']).toContain("default-src 'self'");
    expect(h['Permissions-Policy']).toContain('camera=()');
    // Payment and the clipboard are not switched off.
    expect(h['Permissions-Policy']).not.toMatch(/payment|clipboard|display-capture/);
  });
});
