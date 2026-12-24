import { describe, expect, it } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import {
  RT_COOKIE,
  RT_COOKIE_PATH,
  RT_MARKER_COOKIE,
  clearRefreshCookie,
  cookieHeaderWithoutRefresh,
  readRefreshCookie,
  setRefreshCookie,
} from '@/lib/session-cookie';

const req = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers });
const cookieLine = (res: NextResponse, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? '';

describe('refresh token cookie', () => {
  it('is out of reach of scripts and rides only on the auth routes', () => {
    const res = NextResponse.json({});
    expect(setRefreshCookie(req('https://app.test/x', { host: 'app.test' }), res, 'token')).toBe(true);
    const line = cookieLine(res, RT_COOKIE);
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/Secure/i);
    expect(line).toMatch(/SameSite=strict/i);
    expect(line).toContain(`Path=${RT_COOKIE_PATH}`);
    expect(line).not.toMatch(/Domain=/i);
  });

  it('leaves a readable marker that does not contain the token', () => {
    const res = NextResponse.json({});
    setRefreshCookie(req('https://app.test/x', { host: 'app.test' }), res, 'token');
    const marker = cookieLine(res, RT_MARKER_COOKIE);
    expect(marker).toMatch(/^basefyio_rt_set=1;/);
    expect(marker).not.toMatch(/HttpOnly/i);
    expect(marker).not.toContain('token');
  });

  it('is Secure behind a TLS proxy and on any plain-http host but localhost', () => {
    const secure = (url: string, headers: Record<string, string>) => {
      const res = NextResponse.json({});
      setRefreshCookie(req(url, headers), res, 'token');
      return /Secure/i.test(cookieLine(res, RT_COOKIE));
    };
    expect(secure('http://ui:3000/x', { host: 'app.test', 'x-forwarded-proto': 'https' })).toBe(true);
    expect(secure('http://app.test/x', { host: 'app.test' })).toBe(true);
    expect(secure('http://localhost:3000/x', { host: 'localhost:3000' })).toBe(false);
    expect(secure('http://localhost.evil.test/x', { host: 'localhost.evil.test' })).toBe(true);
  });

  it('sets nothing for a token the browser would drop', () => {
    const res = NextResponse.json({});
    expect(setRefreshCookie(req('https://app.test/x'), res, 'a'.repeat(3801))).toBe(false);
    expect(setRefreshCookie(req('https://app.test/x'), res, '')).toBe(false);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('is cleared on the same path it was set on', () => {
    const res = NextResponse.json({});
    clearRefreshCookie(req('https://app.test/x', { host: 'app.test' }), res);
    expect(cookieLine(res, RT_COOKIE)).toContain(`Path=${RT_COOKIE_PATH}`);
    expect(cookieLine(res, RT_COOKIE)).toMatch(/Max-Age=0/i);
    expect(cookieLine(res, RT_MARKER_COOKIE)).toMatch(/Max-Age=0/i);
  });

  it('is read from the request and never forwarded with the other cookies', () => {
    expect(readRefreshCookie(req('https://app.test/x', { cookie: `a=1; ${RT_COOKIE}=tok` }))).toBe('tok');
    expect(readRefreshCookie(req('https://app.test/x'))).toBeUndefined();
    expect(cookieHeaderWithoutRefresh(`a=1; ${RT_COOKIE}=tok; ${RT_MARKER_COOKIE}=1`)).toBe(`a=1; ${RT_MARKER_COOKIE}=1`);
    expect(cookieHeaderWithoutRefresh(`${RT_COOKIE}=tok`)).toBeNull();
    expect(cookieHeaderWithoutRefresh(null)).toBeNull();
  });
});
