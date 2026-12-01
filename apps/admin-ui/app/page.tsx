import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';

// Send signed-in visitors straight to the dashboard. The cross-subdomain
// `basefyio_logged_in` marker (set on .basefyio.com) is the signal; tokens
// are no longer kept in script-readable cookies (#15). Without this the root
// always bounced to /login, so opening app.basefyio.com in a new tab showed
// "Sign In" even with an active session.
export default async function Home() {
  const c = await cookies();
  const loggedIn = c.get('basefyio_logged_in')?.value === '1';
  redirect(loggedIn ? '/dashboard' : '/login');
}
