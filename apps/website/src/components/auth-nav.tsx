import { cookies } from "next/headers";
import Link from "next/link";

// The admin-ui writes the cross-subdomain marker as `basefyio_logged_in` on
// `.basefyio.com`. `bf_logged_in` is kept only as a fallback for any older
// cookie. A mismatch here is why the marketing nav showed "Sign In" while a
// session was active on app.basefyio.com.
const AUTH_MARKER_KEYS = ["basefyio_logged_in", "bf_logged_in"];

export async function AuthNav({ appUrl }: { appUrl: string }) {
  const cookieStore = await cookies();
  const loggedIn = AUTH_MARKER_KEYS.some(
    (key) => cookieStore.get(key)?.value === "1",
  );

  if (loggedIn) {
    // Green pill with white text so it's obvious the visitor is signed in.
    return (
      <Link
        href={`${appUrl}/dashboard`}
        className="whitespace-nowrap rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium sm:px-3 sm:text-sm text-white transition-colors hover:bg-emerald-700"
      >
        Dashboard
      </Link>
    );
  }

  return (
    <Link
      href={appUrl}
      className="whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-foreground sm:text-sm"
    >
      Sign In
    </Link>
  );
}
