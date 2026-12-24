'use client';

import { useEffect, useState } from 'react';
import { documentLocale } from '@/lib/i18n/document-locale';
import { useSkewRecovery } from '@/lib/use-skew-recovery';
// The one place outside messages.ts that imports a catalog: this page replaces the root layout, so it has no
// provider, and its texts have to be there when nothing else can be loaded.
import english from '../messages/en/globalError.json';

/**
 * The texts of this page in the language of the page it replaces. Another language is a small file of the
 * build; until it has arrived there is no text (undefined) rather than a flash of English, and when it cannot be
 * loaded the page is in English.
 */
function useGlobalErrorText(lang: string): typeof english | undefined {
  const [text, setText] = useState(lang === 'en' ? english : undefined);
  useEffect(() => {
    if (lang === 'en') return;
    let live = true;
    const show = (own: Partial<typeof english>) => live && setText({ ...english, ...own });
    import(`../messages/${lang}/globalError.json`).then((file) => show(file.default), () => show({}));
    return () => {
      live = false;
    };
  }, [lang]);
  return text;
}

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
  const text = useGlobalErrorText(lang);

  useEffect(() => {
    console.error('[GLOBAL_ERROR]', error.message, error.stack, error);
  }, [error]);

  return (
    <html lang={lang} dir={dir} suppressHydrationWarning>
      <body style={{ fontFamily: 'Inter, sans-serif', background: '#0a0a0a', color: '#e5e5e5' }}>
        {reloading ? (
          <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontSize: 14, opacity: 0.7 }}>
            {text?.updating}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', gap: 16, padding: 24 }}>
            <h2 style={{ fontSize: 20, fontWeight: 600 }}>{text?.title}</h2>
            <p role="alert" style={{ fontSize: 14, opacity: 0.7, maxWidth: 480, textAlign: 'center', margin: 0 }}>
              {error.digest ? text?.descriptionWithReference.replace('{reference}', error.digest) : text?.description}
            </p>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={retry}
                style={{ padding: '8px 20px', borderRadius: 8, background: '#3b82f6', color: 'white', border: 'none', cursor: 'pointer', fontSize: 14 }}
              >
                {text?.retry}
              </button>
              <a
                href="/"
                style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid currentColor', color: 'inherit', textDecoration: 'none', fontSize: 14 }}
              >
                {text?.home}
              </a>
            </div>
          </div>
        )}
      </body>
    </html>
  );
}
