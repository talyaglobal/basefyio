'use client';

import { browserStores, clearStoredQueryTabs } from '@/lib/query-storage';
import { forgetSavedJobs } from '@/lib/saved-exports';
import Cookies from 'js-cookie';
import { api } from '@/lib/api';
import { clearTokens, getAccessToken, getIdToken, getRefreshToken, stopProactiveRefresh } from '@/lib/auth';
import { loginUrlWithNotice } from '@/lib/session-end';

/**
 * End this tab's session: stop the refresh timer first (so it cannot restore tokens), read the
 * tokens, clear local state, then ask the API to sign the session out (fire-and-forget; the proxy
 * adds the HttpOnly refresh cookie and clears it). The access token read before clearing goes
 * along as the bearer: the API records its session as ended, so that token is refused at once
 * instead of working until it expires.
 */
export function endThisSession() {
  stopProactiveRefresh();
  const accessToken = getAccessToken();
  const refreshToken = getRefreshToken();
  const idToken = getIdToken();
  clearStoredQueryTabs(browserStores());
  forgetSavedJobs();
  clearTokens();
  Cookies.remove('basefyio_active_team');
  api.auth.logout(refreshToken, undefined, idToken, accessToken).catch(() => {});
}

/** Sign this tab out and go to /login, optionally with a notice. */
export function signOutThisTab(notice?: string) {
  endThisSession();
  window.location.href = notice ? loginUrlWithNotice(notice) : '/login';
}
