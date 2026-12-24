'use client';

import { useEffect, useReducer, useRef, useState, type ComponentType } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { MessagesProvider } from '@/components/messages-provider';
import { Spinner } from '@/components/ui/content-loader';
import { onDemandLoader, type Loaded, type MessageLoaders } from '@/lib/i18n/on-demand-loader';

/** The wait for a dialog: a spinner in the middle of the screen, named in the reader's language. */
function OpeningDialog() {
  const t = useTranslations('common');
  return (
    <div role="status" aria-label={t('loading')} className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
      <Spinner />
    </div>
  );
}

/**
 * A component whose code and texts are downloaded when it is first shown, so that no page carries them:
 *
 *   const FeedbackModal = onDemand({
 *     load: () => import('@/components/feedback-modal').then((m) => m.FeedbackModal),
 *     messages: { feedbackComposer: (locale) => import(`../messages/${locale}/feedbackComposer.json`) },
 *   });
 *
 * With an `open` prop, nothing is loaded before `open` is first true; after that the component stays
 * mounted, so it can close with its animation and keep its state. Without one it loads when it is rendered.
 * `loading` stands in until both have arrived: no text of its own, so no English in another language.
 * `preload` starts the download early, from the hover or focus of the button that opens it.
 * lib/__tests__/i18n-segments.test.ts reads these calls from the source: keep the shape above.
 */
export function onDemand<P extends object>({
  load,
  messages,
  loading: Loading = OpeningDialog,
}: {
  load: () => Promise<ComponentType<P>>;
  messages: MessageLoaders;
  loading?: ComponentType;
}) {
  const loader = onDemandLoader(load, messages);

  function OnDemand(props: P) {
    const locale = useLocale() as AnyLocaleCode;
    const wanted = !('open' in props) || Boolean(props.open);
    const [shown, setShown] = useState(wanted);
    if (wanted && !shown) setShown(true);
    const [, arrived] = useReducer((n: number) => n + 1, 0);
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    // After a change of language the component stays, in the old one, until the new texts are here.
    const last = useRef<Loaded<ComponentType<P>> | undefined>(undefined);

    const ready = loader.get(locale) ?? last.current;
    useEffect(() => {
      last.current = ready;
    }, [ready]);

    useEffect(() => {
      if (!shown || loader.get(locale)) return;
      let live = true;
      loader.load(locale).then(
        () => live && arrived(),
        (error: unknown) => live && setFailure({ error }),
      );
      return () => {
        live = false;
      };
    }, [shown, locale]);

    // To the error boundary, like next/dynamic: a chunk of another release reloads the page there.
    if (failure) throw failure.error;
    if (!shown) return null;
    if (!ready) return wanted ? <Loading /> : null;
    const { Component } = ready;
    return (
      <MessagesProvider messages={ready.messages}>
        <Component {...props} />
      </MessagesProvider>
    );
  }

  /** Starts the download; a failure shows when the component is opened, not here. */
  const preload = (locale: string) => void loader.load(locale as AnyLocaleCode).catch(() => {});
  return Object.assign(OnDemand, { preload });
}
