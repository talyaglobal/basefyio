import { NextRequest } from 'next/server';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await params;

  // The token travels in the header only, never in the address (#15).
  const token = request.headers.get('authorization');

  const target = `${BACKEND_URL}/api/projects/import-supabase/jobs/${jobId}/events`;

  const upstream = await fetch(target, {
    headers: {
      ...(token
        ? { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` }
        : {}),
      Accept: 'text/event-stream',
    },
  });

  if (!upstream.ok || !upstream.body) {
    return new Response(
      JSON.stringify({ message: 'Failed to connect to import job stream', code: 'IMPORT_STREAM_FAILED' }), // i18n-lint-disable-line -- translated by its code (errors catalog)
      { status: upstream.status || 502, headers: { 'Content-Type': 'application/json' } },
    );
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
