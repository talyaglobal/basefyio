import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { headers } from 'next/headers';
import { Toaster } from 'sonner';
import { RippleRoot } from '@/components/ui/state-layer';
import { ImportProgressProvider } from '@/lib/import-progress-context';
import { ImportProgressToast } from '@/components/import-progress-toast';
import { ExportProgressProvider } from '@/lib/export-progress-context';
import { ExportProgressToast } from '@/components/export-progress-toast';
import { ThemeProvider } from '@/components/theme-provider';
import { NotificationsProvider } from '@/lib/notifications-context';
import { GlobalErrorCatcher } from '@/components/global-error-catcher';
import { VersionSkewGuard } from '@/components/version-skew-guard';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { NONCE_HEADER } from '@/lib/csp';
import './globals.css';

// The three families of the design system, from packages/ui: no network at build time and no
// third-party request. No `declarations` option: Turbopack does not apply it to the variable
// (found while moving the site to Next 16), and base.css falls back to the family names anyway.
const Inter = localFont({
  src: [
    { path: '../node_modules/@basefyio/ui/fonts/Inter-Variable.woff2', weight: '100 900', style: 'normal' },
    { path: '../node_modules/@basefyio/ui/fonts/Inter-Italic-Variable.woff2', weight: '100 900', style: 'italic' },
  ],
  variable: '--font-bf-sans',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

const Manrope = localFont({
  src: [{ path: '../node_modules/@basefyio/ui/fonts/Manrope-Variable.woff2', weight: '200 800', style: 'normal' }],
  variable: '--font-bf-display',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

const SourceCodePro = localFont({
  src: [
    { path: '../node_modules/@basefyio/ui/fonts/SourceCodePro-Variable.woff2', weight: '200 900', style: 'normal' },
    { path: '../node_modules/@basefyio/ui/fonts/SourceCodePro-Italic-Variable.woff2', weight: '200 900', style: 'italic' },
  ],
  variable: '--font-bf-mono',
  display: 'swap',
  // Only code blocks use it, mostly below the first screen: no preload.
  preload: false,
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
});

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://app.basefyio.com';
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com';

export const metadata: Metadata = {
  title: {
    default: 'basefyio — Backend Platform',
    template: process.env.NEXT_PUBLIC_RELEASE_STAGE?.toLowerCase() === 'beta' ? '%s | basefyio beta' : '%s | basefyio',
  },
  description:
    'Backend platform with a dedicated database per project, authentication, storage, real-time APIs, and team collaboration — run it in the cloud or on your own server.',
  metadataBase: new URL(APP_URL),
  icons: {
    icon: '/icon.svg',
    apple: '/apple-icon.svg',
  },
  openGraph: {
    type: 'website',
    siteName: 'basefyio',
    title: 'basefyio — Backend Platform',
    description:
      'Backend platform with database management, authentication, storage, real-time APIs, and team collaboration.',
    url: SITE_URL,
  },
  twitter: {
    card: 'summary',
    title: 'basefyio — Backend Platform',
    description:
      'Backend platform with database management, authentication, storage, real-time APIs, and team collaboration.',
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Reading the request makes every page render per request, which is what lets Next.js put the
  // Content-Security-Policy nonce on its scripts (lib/csp.ts). Do not remove it, and do not add a
  // `force-static` page: its scripts would be blocked.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    // .bf-scope on <html>: the base styles of packages/ui (fonts, mono, selection, focus, reduced
    // motion) apply to every page; next-themes adds .dark to the same element.
    <html lang="en" suppressHydrationWarning className={`bf-scope ${Inter.variable} ${Manrope.variable} ${SourceCodePro.variable}`}>
      <body>
        <GlobalErrorCatcher />
        <VersionSkewGuard />
        <ThemeProvider nonce={nonce}>
          <ImportProgressProvider>
            <ExportProgressProvider>
              <NotificationsProvider>
                {children}
                <ImportProgressToast />
                <ExportProgressToast />
                <ConfirmDialogHost />
              </NotificationsProvider>
            </ExportProgressProvider>
          </ImportProgressProvider>
          <Toaster position="bottom-right" richColors />
          <RippleRoot />
        </ThemeProvider>
      </body>
    </html>
  );
}
