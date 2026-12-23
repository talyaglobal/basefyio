import { MobileCallbackView } from './callback-view';

// Read at request time: the switch belongs to the running installation, not to the build.
export const dynamic = 'force-dynamic';

export default function MobileCallbackPage() {
  return <MobileCallbackView customScheme={process.env.MOBILE_CUSTOM_SCHEME_FALLBACK === 'true'} />;
}
