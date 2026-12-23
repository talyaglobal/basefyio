import Script from "next/script";

/**
 * GA4 Google tag (gtag.js). Rendered by CookieConsent only, after the page is live, so no request
 * goes to Google before the visitor's choice is known.
 *
 * `page_language` is the language the page is shown in, on the page view and every later event: all
 * languages share one address, so the address cannot tell. GA's own `language` is the browser's.
 *
 * Set `NEXT_PUBLIC_GA_MEASUREMENT_ID=""` to disable. Do not set it to empty in
 * production `.env` unless you intend to turn GA off (empty overrides Dockerfile defaults).
 */
function getMeasurementId(): string | null {
  const v = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  if (v === "") return null;
  const trimmed = (v ?? "G-99MKTVXWZV").trim();
  return trimmed || null;
}

export function GoogleAnalytics() {
  const measurementId = getMeasurementId();
  if (!measurementId) return null;

  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${measurementId}`}
        strategy="afterInteractive"
      />
      <Script id="google-analytics" strategy="afterInteractive">
        {`
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${measurementId}', { send_page_view: true, page_language: document.documentElement.lang });
        `.trim()}
      </Script>
    </>
  );
}
