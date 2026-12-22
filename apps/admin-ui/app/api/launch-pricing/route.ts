import { NextResponse } from 'next/server';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';

// Public launch-price settings (the same cached read the website uses), kept off the force-dynamic proxy.
export const revalidate = 60;

export async function GET() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/billing/launch-pricing`, { next: { revalidate: 60 } });
    if (!res.ok) return NextResponse.json(null, { status: res.status });
    return NextResponse.json(await res.json(), {
      headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=30' },
    });
  } catch {
    return NextResponse.json(null, { status: 502 });
  }
}
