import { appLinksResponse, appleAppSiteAssociation } from '@/lib/mobile-app-links';

// Read at request time: the value belongs to the running installation, not to the build.
export const dynamic = 'force-dynamic';

export function GET() {
  return appLinksResponse(appleAppSiteAssociation({ MOBILE_IOS_APP_ID: process.env.MOBILE_IOS_APP_ID }));
}
