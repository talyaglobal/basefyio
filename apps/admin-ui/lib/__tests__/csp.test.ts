import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildCsp, connectSources, createNonce, cspHeader } from '../csp';
import { middleware } from '../../middleware';

const PROD = { host: 'app.basefyio.com', protocol: 'https' };
const directive = (policy: string, name: string) =>
  policy.split('; ').find((d) => d.startsWith(`${name} `))?.split(' ').slice(1) ?? [];

describe('buildCsp', () => {
  const policy = buildCsp({ ...PROD, nonce: 'abc' }, { NODE_ENV: 'production' });

  it('runs scripts by nonce only: no unsafe-inline, no unsafe-eval', () => {
    const script = directive(policy, 'script-src');
    expect(script).toContain("'nonce-abc'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(directive(policy, 'default-src')).toEqual(["'self'"]);
  });

  it('keeps what the short policy enforced before', () => {
    expect(directive(policy, 'frame-ancestors')).toEqual(["'self'"]);
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'self'"]);
  });

  it('keeps card entry, the human check and the PDF preview working', () => {
    const script = directive(policy, 'script-src');
    for (const host of ['https://js.stripe.com', 'https://api.payfyio.com', 'https://challenges.cloudflare.com']) {
      expect(script).toContain(host);
    }
    expect(directive(policy, 'connect-src')).toContain('https://api.stripe.com');
    expect(directive(policy, 'frame-src')).toEqual(["'self'", 'blob:', 'https:']);
  });

  it('allows eval only in development', () => {
    expect(directive(buildCsp({ ...PROD, nonce: 'n' }, { NODE_ENV: 'development' }), 'script-src')).toContain("'unsafe-eval'");
  });
});

describe('connectSources', () => {
  it('reaches the API, storage and docs of the domain the dashboard is on', () => {
    for (const host of ['app.example.com', 'admin.example.com:443']) {
      expect(connectSources({ host, protocol: 'https' }, {})).toEqual(
        expect.arrayContaining(['https://api.example.com', 'https://storage.example.com', 'https://docs.example.com', 'wss://api.example.com']),
      );
    }
  });

  it('reaches the other ports of a local installation', () => {
    expect(connectSources({ host: 'localhost:3000', protocol: 'http' }, {})).toEqual(
      expect.arrayContaining(['http://localhost:*', 'ws://localhost:*']),
    );
    expect(connectSources({ host: '10.0.0.5:3000', protocol: 'http' }, {})).toContain('http://10.0.0.5:*');
  });

  it('adds the configured origins, and only well-formed ones', () => {
    const got = connectSources(PROD, {
      NEXT_PUBLIC_API_URL: 'https://baas.other.net/api',
      CSP_CONNECT_SRC: "https://s3.other.net, 'unsafe-inline';script-src *",
    });
    expect(got).toContain('https://baas.other.net');
    expect(got).toContain('https://s3.other.net');
    expect(got.join(' ')).not.toMatch(/unsafe|;|\*/);
  });

  it('ignores a host that is not a host name', () => {
    const got = connectSources({ host: 'app.x.com; script-src *', protocol: 'https' }, {});
    expect(got.join(' ')).not.toMatch(/;|\*|x\.com/);
  });
});

describe('cspHeader', () => {
  it('enforces unless the mode is report-only', () => {
    expect(cspHeader('p', {})).toEqual(['Content-Security-Policy', 'p']);
    expect(cspHeader('p', { CSP_MODE: 'something' })).toEqual(['Content-Security-Policy', 'p']);
    expect(cspHeader('p', { CSP_MODE: ' Report-Only ' })).toEqual(['Content-Security-Policy-Report-Only', 'p']);
  });
});

describe('middleware', () => {
  afterEach(() => vi.unstubAllEnvs());
  const run = (url: string, headers: Record<string, string> = {}) =>
    middleware(new NextRequest(url, { headers: { host: new URL(url).host, ...headers } }));

  it('hands the renderer the same nonce it sends the browser, a new one per request', () => {
    const seen = new Set<string>();
    for (const p of ['/login', '/dashboard/billing', '/', '/changelog/x', '/no-such-page']) {
      const res = run(`https://app.basefyio.com${p}`, { 'x-nonce': 'spoofed', 'content-security-policy': "script-src 'nonce-spoofed'" });
      const nonce = res.headers.get('x-middleware-request-x-nonce')!;
      const policy = res.headers.get('content-security-policy')!;
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(policy).toContain(`'nonce-${nonce}'`);
      expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
      seen.add(nonce);
    }
    expect(seen.size).toBe(5);
  });

  it('CSP_MODE=report-only still gives the renderer the nonce', () => {
    vi.stubEnv('CSP_MODE', 'report-only');
    const res = run('https://app.basefyio.com/login');
    // Not even the short one: Next.js would read it instead of the request's and find no nonce.
    expect(res.headers.get('content-security-policy')).toBeNull();
    expect(res.headers.get('content-security-policy-report-only')).toContain("'strict-dynamic'");
    expect(res.headers.get('x-middleware-request-content-security-policy')).toContain("'nonce-");
  });

  it('still redirects as before', () => {
    expect(run('https://app.basefyio.com/console/seo').headers.get('location')).toBe('https://admin.basefyio.com/console/seo');
    expect(run('https://admin.basefyio.com/').headers.get('location')).toBe('https://admin.basefyio.com/console');
    expect(run('https://app.basefyio.com/dashboard', { cookie: 'basefyio_force_password_change=1' }).headers.get('location')).toBe(
      'https://app.basefyio.com/set-new-password',
    );
  });

  it('createNonce is 128 bits of base64', () => {
    expect(atob(createNonce())).toHaveLength(16);
  });
});

describe('the source keeps the policy workable', () => {
  const root = path.join(__dirname, '../..');
  const files = ['app', 'components', 'contexts', 'lib'].flatMap((dir) =>
    (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__') && !/\.test\.tsx?$/.test(f))
      .map((f) => path.join(dir, f)),
  );
  const matching = (re: RegExp) => files.filter((f) => re.test(fs.readFileSync(path.join(root, f), 'utf8')));

  it('no page is prerendered: it would carry no nonce and none of its scripts would run', () => {
    const page = (f: string) => !f.endsWith('route.ts');
    expect(matching(/dynamic\s*=\s*['"](?:force-static|error)['"]/).filter(page)).toEqual([]);
    expect(matching(/generateStaticParams/)).toEqual([]);
    expect(matching(/await headers\(\)\)\.get\(NONCE_HEADER\)/)).toEqual([path.join('app', 'layout.tsx')]);
  });

  it('zod comes from lib/zod.ts, which turns its eval-based compiler off', () => {
    expect(matching(/from ['"]zod(?:\/[^'"]*)?['"]/)).toEqual([path.join('lib', 'zod.ts')]);
  });
});
