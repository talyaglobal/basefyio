'use client';

import { browserStores, clearStoredQueryTabs } from '@/lib/query-storage';
import Cookies from 'js-cookie';
import { api } from '@/lib/api';
import { clearTokens, getIdToken, getRefreshToken, stopProactiveRefresh } from '@/lib/auth';
import { loginUrlWithNotice } from '@/lib/session-end';

/**
 * Sign this tab out and go to /login, optionally with a notice. Same steps as the header's
 * sign-out: stop the refresh timer first, clear local state, let the proxy clear the HttpOnly
 * cookie (fire-and-forget; the session may already be ended server-side).
 */
export function signOutThisTab(notice?: string) {
  stopProactiveRefresh();
  const refreshToken = getRefreshToken();
  const idToken = getIdToken();
  clearStoredQueryTabs(browserStores());
  clearTokens();
  Cookies.remove('basefyio_active_team');
  api.auth.logout(refreshToken, undefined, idToken).catch(() => {});
  window.location.href = notice ? loginUrlWithNotice(notice) : '/login';
}
