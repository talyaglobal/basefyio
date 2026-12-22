'use client';

import { useEffect, useState } from 'react';
import { documentLocale } from '@/lib/i18n/document-locale';
import { useSkewRecovery } from '@/lib/use-skew-recovery';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // A chunk of another release (a deploy happened while the tab was open) reloads once.
  const { reloading, retry } = useSkewRecovery(error, reset);

  // Read once, before this <html> replaces the one the server wrote.
  const [{ lang, dir }] = useState(documentLocale);

  useEffect(() => {
    console.error('[GLOBAL_ERROR]', error.message, error.stack, error);
  }, [error]);

  return (
    <html lang={lang} dir={dir} suppressHydrationWarning>
      <body style={{ fontFamily: 'Inter, sans-serif', background: '#0a0a0a', color: '#e5e5e5' }}>
        {reloading ? (
          <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontSize: 14, opacity: 0.7 }}>
            Updating to the latest version…
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', gap: 16, padding: 24 }}>
            <h2 style={{ fontSize: 20, fontWeight: 600 }}>Something went wrong</h2>
            <p role="alert" style={{ fontSize: 14, opacity: 0.7, maxWidth: 480, textAlign: 'center', margin: 0 }}>
              An unexpected error occurred. Please try again. If it keeps happening, contact support
              {error.digest ? ` and quote reference ${error.digest}` : ''}.
            </p>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={retry}
                style={{ padding: '8px 20px', borderRadius: 8, background: '#3b82f6', color: 'white', border: 'none', cursor: 'pointer', fontSize: 14 }}
              >
                Try again
              </button>
              <a
                href="/"
                style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid currentColor', color: 'inherit', textDecoration: 'none', fontSize: 14 }}
              >
                Go to the dashboard
              </a>
            </div>
          </div>
        )}
      </body>
    </html>
  );
}
