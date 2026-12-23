import { androidAssetLinks, appLinksResponse } from '@/lib/mobile-app-links';

// Read at request time: the values belong to the running installation, not to the build.
export const dynamic = 'force-dynamic';

export function GET() {
  return appLinksResponse(
    androidAssetLinks({
      MOBILE_ANDROID_PACKAGE: process.env.MOBILE_ANDROID_PACKAGE,
      MOBILE_ANDROID_CERT_SHA256: process.env.MOBILE_ANDROID_CERT_SHA256,
    }),
  );
}
