import { NextResponse } from 'next/server';

// Which build this pod serves (docs/ops/next-skew-protection.md). The blue/green smoke
// test compares it with the image it deployed, and src/components/version-skew-guard.tsx
// compares it with the build the open page runs. Both values are fixed at build time,
// so the answer is prerendered; browsers and proxies may keep it for 30 s.
export const dynamic = 'force-static';

export function GET() {
  return NextResponse.json(
    {
      app: 'website',
      buildId: process.env.NEXT_PUBLIC_BUILD_ID || 'development',
      version: process.env.NEXT_PUBLIC_RELEASE_VERSION || null,
    },
    { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=30' } },
  );
}
