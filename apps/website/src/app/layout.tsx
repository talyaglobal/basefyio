import type { Metadata } from "next";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "@basefyio/i18n";
import { zoneHintScript } from "@basefyio/i18n/zone-hint";
import { SiteLocaleProvider } from "@/components/i18n/locale-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { CookieConsent } from "@/components/cookie-consent";
import { SiteJsonLd } from "@/components/site-json-ld";
import { VersionSkewGuard } from "@/components/version-skew-guard";
import { allSurfaceLocales } from "@/lib/i18n/enabled";
import { localizeAbsoluteUrl } from "@/lib/i18n/href";
import { getSiteLocale } from "@/lib/i18n/server";
import { ogLocale, SITE } from "@/lib/seo/site";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import "./globals.css";

// The three families of the design system, from packages/ui (no network at build time, no
// third-party request). next/font names the @font-face family after the declaration below,
// so devtools shows "Inter", "Manrope" and "Source Code Pro" (the names base.css falls back to).
const Inter = localFont({
  src: [
    { path: "../../node_modules/@basefyio/ui/fonts/Inter-Variable.woff2", weight: "100 900", style: "normal" },
    { path: "../../node_modules/@basefyio/ui/fonts/Inter-Italic-Variable.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-bf-sans",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const Manrope = localFont({
  src: [{ path: "../../node_modules/@basefyio/ui/fonts/Manrope-Variable.woff2", weight: "200 800", style: "normal" }],
  variable: "--font-bf-display",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const SourceCodePro = localFont({
  src: [
    { path: "../../node_modules/@basefyio/ui/fonts/SourceCodePro-Variable.woff2", weight: "200 900", style: "normal" },
    { path: "../../node_modules/@basefyio/ui/fonts/SourceCodePro-Italic-Variable.woff2", weight: "200 900", style: "italic" },
  ],
  variable: "--font-bf-mono",
  display: "swap",
  // Only code blocks use it, mostly below the first screen: no preload.
  preload: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

// One source for the default title and description: lib/seo/site.ts (also read by buildMetadata and the feed).
const defaultTitle = SITE.defaultTitle;
const defaultDescription = SITE.defaultDescription;

/**
 * Search Console / Bing Webmaster verification tags, read from the server
 * environment at request time (the values are not secrets). A tag is rendered
 * only when its variable is set. NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION is kept
 * as a fallback for existing setups.
 */
function verificationMetadata(): Pick<Metadata, "verification"> {
  const google =
    process.env.GOOGLE_SITE_VERIFICATION ||
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION;
  const bing = process.env.BING_SITE_VERIFICATION;
  if (!google && !bing) return {};
  return {
    verification: {
      ...(google ? { google } : {}),
      ...(bing ? { other: { "msvalidate.01": bing } } : {}),
    },
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const siteUrl = await getSiteUrlFromRequest();
  const metadataBase = new URL(siteUrl);
  const { locale } = await getSiteLocale();

  return {
    metadataBase,
    title: {
      default: defaultTitle,
      template: "%s | basefyio",
    },
    description: defaultDescription,
    applicationName: "basefyio",
    alternates: {
      types: {
        "application/rss+xml": [{ url: "/feed.xml", title: "basefyio Blog" }],
      },
    },
    keywords: [
      "basefyio",
      "backend as a service",
      "BaaS",
      "developer backend",
      "database API",
      "REST API",
      "JavaScript SDK",
      "TypeScript SDK",
      "authentication API",
      "hosted database",
      "REST API",
      "hosted database",
      "no-code backend",
      "CLI database",
    ],
    authors: [{ name: "basefyio" }],
    creator: "basefyio",
    openGraph: {
      type: "website",
      locale: ogLocale(locale),
      siteName: "basefyio",
      url: localizeAbsoluteUrl(siteUrl, locale),
      title: defaultTitle,
      description: defaultDescription,
    },
    twitter: {
      card: "summary_large_image",
      title: defaultTitle,
      description: defaultDescription,
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
      },
    },
    ...verificationMetadata(),
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { locale, source, enabled } = await getSiteLocale();
  // Looks the language up from the browser's time zone, only when nothing in the request named one.
  // The hint cookie is shared by every basefyio host, so the languages of all of them are looked up.
  const zoneScript = source === "default" ? zoneHintScript({ enabled: allSurfaceLocales() }) : "";

  return (
    // .bf-scope on <html>: every page uses the design tokens (packages/ui/tokens-scoped.css);
    // next-themes adds .dark to the same element, which the tokens read as `.bf-scope.dark`.
    <html
      lang={locale}
      dir={getLocale(locale)?.dir ?? "ltr"}
      data-locale-source={source}
      suppressHydrationWarning
      className={`bf-scope ${Inter.variable} ${Manrope.variable} ${SourceCodePro.variable}`}
    >
      {zoneScript ? (
        <head>
          <script dangerouslySetInnerHTML={{ __html: zoneScript }} />
        </head>
      ) : null}
      <body className="min-h-screen bg-background text-foreground antialiased">
        {/* No client component reads a catalog yet: pass the namespaces it needs here when one does. */}
        <NextIntlClientProvider messages={null}>
          <SiteLocaleProvider locale={locale} reload={source === "none"} multilingual={enabled.length > 1}>
            <ThemeProvider>
              <SiteJsonLd />
              {children}
              <VersionSkewGuard />
              <CookieConsent />
            </ThemeProvider>
          </SiteLocaleProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
