"use client";

import { useSiteLocale } from "@/components/i18n/locale-provider";
import { handOverLanguage } from "@/lib/i18n/app-handover";
import { TextButton } from "@/ui/text-button";

/**
 * Feedback entry point for the marketing/content site.
 *
 * Submitting feedback needs the user's authenticated session, which lives in
 * the app origin (app.basefyio.com) — the marketing origin can't read it
 * (cross-site storage isolation, and the JWT is deliberately not a root cookie).
 * So this routes to the authenticated feedback composer when signed in, and to
 * login otherwise. The `basefyio_logged_in` marker is a readable root-domain
 * cookie, so we can tell which case applies client-side.
 */
function isLoggedIn(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split("; ").some((c) => c.startsWith("basefyio_logged_in=1"));
}

export function MarketingFeedbackClient({ label, appUrl, className }: { label: string; appUrl: string; className?: string }) {
  const { multilingual } = useSiteLocale();
  function go() {
    // A button, not a link: the listener for links to the dashboard does not see it.
    if (multilingual) handOverLanguage();
    const base = appUrl.replace(/\/+$/, "");
    if (isLoggedIn()) {
      // Lands on the dashboard with the feedback composer auto-opened.
      window.location.href = `${base}/dashboard?feedback=compose`;
    } else {
      // Send unauthenticated visitors to login, returning to compose afterward.
      const next = encodeURIComponent("/dashboard?feedback=compose");
      window.location.href = `${base}/login?next=${next}`;
    }
  }

  return (
    <TextButton onClick={go} className={className}>
      {label}
    </TextButton>
  );
}
