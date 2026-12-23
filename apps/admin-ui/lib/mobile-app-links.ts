/**
 * The two files that tie the mobile apps to this domain, so https://<dashboard>/mobile-callback opens the app
 * (app/.well-known/*). Built from the environment at request time; unset means 404 and nothing is claimed.
 *
 * Only /mobile-callback is claimed. A sign-in page must never be: the app opens it in the browser, and a claimed
 * link would throw the user back into the app in the middle of signing in.
 */
const APP_LINK_PATH = '/mobile-callback';

type Env = Record<string, string | undefined>;

/** `MOBILE_IOS_APP_ID`: `<TeamID>.<bundle id>`. */
export function appleAppSiteAssociation(env: Env): object | null {
  const appId = (env.MOBILE_IOS_APP_ID ?? '').trim();
  if (!/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(appId)) return null;
  return {
    applinks: {
      details: [{ appIDs: [appId], components: [{ '/': APP_LINK_PATH, comment: 'End of the sign-in in the browser' }] }],
    },
    // ASWebAuthenticationSession takes an https callback only for a host with this association. It opens no links.
    webcredentials: { apps: [appId] },
  };
}

/** `MOBILE_ANDROID_PACKAGE` and `MOBILE_ANDROID_CERT_SHA256` (several fingerprints separated by commas). */
export function androidAssetLinks(env: Env): object[] | null {
  const packageName = (env.MOBILE_ANDROID_PACKAGE ?? '').trim();
  const fingerprints = (env.MOBILE_ANDROID_CERT_SHA256 ?? '')
    .split(',')
    .map((f) => f.trim().toUpperCase())
    .filter(Boolean);
  if (!/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(packageName)) return null;
  if (!fingerprints.length || !fingerprints.every((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f))) return null;
  const relation = 'delegate_permission/common.handle_all_urls';
  return [
    {
      relation: [relation],
      target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: fingerprints },
      // Android 15+ narrows the app's own filter to these paths; older versions use the filter in its manifest.
      relation_extensions: { [relation]: { dynamic_app_link_components: [{ '/': APP_LINK_PATH }] } },
    },
  ];
}

/** 200 application/json, or 404 while the app is not configured. Never a redirect: both platforms refuse one. */
export function appLinksResponse(body: object | null): Response {
  if (!body) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}
