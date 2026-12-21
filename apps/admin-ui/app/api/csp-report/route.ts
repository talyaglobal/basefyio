import { createRateLimiter, formatViolation, parseCspReports, readCapped } from '@/lib/csp-report';

// Receives Content-Security-Policy-Report-Only violation reports (see next.config.js). The
// browser posts them without credentials, so there is no session here, and middleware.ts does
// not match /api. Whatever arrives, the answer is 204: a report endpoint must never be a source
// of errors, and it must not tell a caller anything.
export const dynamic = 'force-dynamic';

const allow = createRateLimiter();
const noContent = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  try {
    if (!allow()) return noContent();
    const type = (req.headers.get('content-type') || '').toLowerCase();
    if (!type.includes('application/csp-report') && !type.includes('application/reports+json') && !type.includes('application/json')) {
      return noContent();
    }
    const raw = await readCapped(req);
    if (raw === null) return noContent();
    for (const v of parseCspReports(raw)) console.warn(formatViolation(v));
  } catch {
    // swallowed on purpose
  }
  return noContent();
}
