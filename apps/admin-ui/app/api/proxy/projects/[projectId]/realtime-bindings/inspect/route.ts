/**
 * Dedicated SSE proxy for the Realtime page's live inspector
 * (`GET /api/projects/:projectId/realtime-bindings/inspect`).
 *
 * The catch-all `[...path]` route has maxDuration=60 and may buffer streaming
 * bodies, which cuts a long-lived SSE connection; this route streams the
 * upstream body through untouched, like `realtime/stream`.
 */

import { NextRequest } from 'next/server';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const token = request.headers.get('Authorization');

  const target = new URL(
    `${BACKEND_URL}/api/projects/${encodeURIComponent(projectId)}/realtime-bindings/inspect`,
  );
  const channels = request.nextUrl.searchParams.get('channels');
  if (channels) target.searchParams.set('channels', channels);

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      headers: {
        ...(token
          ? { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` }
          : {}),
        Accept: 'text/event-stream',
      },
      signal: request.signal,
    });
  } catch {
    return new Response(JSON.stringify({ message: 'Failed to connect to realtime inspector', code: 'REALTIME_INSPECTOR_FAILED' }), { // i18n-lint-disable-line -- translated by its code (errors catalog)
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!upstream.ok || !upstream.body) {
    // Pass the API's own error (403 not a member, 400 bad channel) through.
    return new Response(upstream.ok ? JSON.stringify({ message: 'Failed to connect to realtime inspector', code: 'REALTIME_INSPECTOR_FAILED' }) : upstream.body, { // i18n-lint-disable-line -- translated by its code (errors catalog)
      status: upstream.ok ? 502 : upstream.status,
      headers: { 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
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
