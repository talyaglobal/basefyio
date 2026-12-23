/**
 * Dedicated SSE proxy for the assistant's streamed reply (POST /ai/chat/stream, #161).
 *
 * The catch-all `[...path]/route.ts` caps a request at 60 s and does not pass
 * the browser's disconnect upstream. Here the browser's abort signal is
 * forwarded, so Stop in the panel closes the API connection, and the API in
 * turn aborts the OpenAI request. The body is streamed through unbuffered.
 */

import { NextRequest, NextResponse } from 'next/server';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

/** Same-origin check for this state-changing request (CSRF), as in the catch-all proxy. */
function sameOrigin(request: NextRequest): boolean {
  const host = request.headers.get('host');
  if (!host) return false;
  const origin = request.headers.get('origin') || request.headers.get('referer');
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ message: 'Forbidden', code: 'PROXY_FORBIDDEN' }, { status: 403 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
  }

  const headers = new Headers();
  const auth = request.headers.get('authorization');
  if (auth) headers.set('Authorization', auth);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', 'text/event-stream');
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) headers.set('X-Forwarded-For', forwardedFor);
  // Behind Cloudflare the forwarded address is the edge's; the API reads the visitor from this one.
  const visitor = request.headers.get('cf-connecting-ip');
  if (visitor) headers.set('CF-Connecting-IP', visitor);

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/api/ai/chat/stream`, {
      method: 'POST',
      headers,
      body: await request.text(),
      signal: request.signal,
    });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return NextResponse.json({ message: 'Backend unreachable', code: 'BACKEND_UNREACHABLE' }, { status: 502 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
  }

  const ct = upstream.headers.get('content-type') || '';
  if (!upstream.ok || !upstream.body || !ct.includes('text/event-stream')) {
    // A refusal before the stream (403 plan gate, 400, 404 flag off): pass it on as is.
    const text = await upstream.text().catch(() => '');
    return new NextResponse(text, {
      status: upstream.status,
      headers: { 'content-type': ct || 'application/json' },
    });
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
