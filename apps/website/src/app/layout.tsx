import type { Metadata } from "next";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { ThemeProvider } from "@/components/theme-provider";
import { GoogleAnalytics } from "@/components/google-analytics";
import { DataFastAnalytics } from "@/components/datafast-analytics";
import { SiteJsonLd } from "@/components/site-json-ld";
import { VersionSkewGuard } from "@/components/version-skew-guard";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import "./globals.css";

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
    <html lang="en" suppressHydrationWarning>
      <body
        className="font-sans antialiased min-h-screen bg-background text-foreground"
      >
        <GoogleAnalytics />
        <DataFastAnalytics />
        <ThemeProvider>
          <SiteJsonLd />
          {children}
          <VersionSkewGuard />
        </ThemeProvider>
      </body>
    </html>
  );
}
