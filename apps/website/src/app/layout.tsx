import type { Metadata } from "next";
import localFont from "next/font/local";
import { ThemeProvider } from "@/components/theme-provider";
import { CookieConsent } from "@/components/cookie-consent";
import { SiteJsonLd } from "@/components/site-json-ld";
import { VersionSkewGuard } from "@/components/version-skew-guard";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import "./globals.css";

// The two families of the design system, from packages/ui (no network at build time, no
// third-party request). next/font names the @font-face family after the declaration below,
// so devtools shows "Schibsted Grotesk" and "JetBrains Mono" (the names base.css falls back to).
const SchibstedGrotesk = localFont({
  src: [
    { path: "../../node_modules/@basefyio/ui/fonts/SchibstedGrotesk-Variable.woff2", weight: "400 700", style: "normal" },
    { path: "../../node_modules/@basefyio/ui/fonts/SchibstedGrotesk-Italic-Variable.woff2", weight: "400 700", style: "italic" },
  ],
  declarations: [{ prop: "font-family", value: "'Schibsted Grotesk'" }],
  variable: "--font-bf-sans",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const JetBrainsMono = localFont({
  src: [
    { path: "../../node_modules/@basefyio/ui/fonts/JetBrainsMono-Variable.woff2", weight: "400 700", style: "normal" },
    { path: "../../node_modules/@basefyio/ui/fonts/JetBrainsMono-Italic-Variable.woff2", weight: "400 700", style: "italic" },
  ],
  declarations: [{ prop: "font-family", value: "'JetBrains Mono'" }],
  variable: "--font-bf-mono",
  display: "swap",
  // Only code blocks use it, mostly below the first screen: no preload.
  preload: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

const defaultTitle =
  "basefyio — database BaaS & REST API for Developers";
const defaultDescription =
  "basefyio: hosted database, auth, storage, and auto REST API for developers. SDK, CLI, powerful query syntax. Ship backends in minutes.";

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
      locale: "en_US",
      siteName: "basefyio",
      url: siteUrl,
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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // .bf-scope on <html>: every page uses the design tokens (packages/ui/tokens-scoped.css);
    // next-themes adds .dark to the same element, which the tokens read as `.bf-scope.dark`.
    <html
      lang="en"
      suppressHydrationWarning
      className={`bf-scope ${SchibstedGrotesk.variable} ${JetBrainsMono.variable}`}
    >
      <body className="min-h-screen bg-background text-foreground antialiased">
        <ThemeProvider>
          <SiteJsonLd />
          {children}
          <VersionSkewGuard />
          <CookieConsent />
        </ThemeProvider>
      </body>
    </html>
  );
}
