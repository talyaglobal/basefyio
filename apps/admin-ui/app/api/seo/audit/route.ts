import { NextRequest, NextResponse } from 'next/server';
import { runSeoAudit } from '@/lib/seo-audit';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';
const SITE_URL = process.env.SEO_AUDIT_SITE_URL || 'https://basefyio.com';

export const dynamic = 'force-dynamic';
// The audit fetches the sitemap plus a sample of pages, so it needs longer than
// the default budget.
export const maxDuration = 60;

/**
 * Fails closed: without a valid ROOT token this returns 401/403 and never runs
 * the audit. The audit makes outbound requests, so it must not be open.
 */
async function requireRoot(request: NextRequest): Promise<NextResponse | null> {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) {
    return NextResponse.json({ message: 'Unauthorized', code: 'SEO_AUDIT_UNAUTHORIZED' }, { status: 401 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
  }
  try {
    const res = await fetch(`${BACKEND_URL}/api/auth/profile`, {
      headers: { authorization: auth },
      cache: 'no-store',
    });
    if (!res.ok) {
      return NextResponse.json({ message: 'Unauthorized', code: 'SEO_AUDIT_UNAUTHORIZED' }, { status: 401 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
    }
    const profile = (await res.json()) as { role?: string };
    if (profile.role !== 'ROOT') {
      return NextResponse.json({ message: 'Forbidden', code: 'SEO_AUDIT_FORBIDDEN' }, { status: 403 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
    }
    return null;
  } catch {
    return NextResponse.json({ message: 'Could not verify session', code: 'SEO_AUDIT_SESSION_UNVERIFIED' }, { status: 503 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
  }
}

export async function GET(request: NextRequest) {
  const denied = await requireRoot(request);
  if (denied) return denied;

  try {
    const result = await runSeoAudit(SITE_URL);
    return NextResponse.json(result);
  } catch (err) {
    // The audit's own sentence has no code: it is shown as it is.
    if (err instanceof Error) return NextResponse.json({ message: err.message }, { status: 500 });
    return NextResponse.json({ message: 'Audit failed', code: 'SEO_AUDIT_FAILED' }, { status: 500 }); // i18n-lint-disable-line -- translated by its code (errors catalog)
  }
}
