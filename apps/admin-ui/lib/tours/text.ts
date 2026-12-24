/**
 * The tour's words in the reader's language. The English of the steps stays in lib/tours/definitions (which
 * scripts/check-tours.js checks); messages/en/tours.json is made from it (tourCatalog, lib/__tests__/tours-catalog.test.ts)
 * and a translation is laid over that. A step or a language without a translation shows the English text.
 */
import type { AnyLocaleCode } from '@basefyio/i18n';
import { createTranslator } from 'next-intl';
import { overEnglish, type Tree } from '@/lib/i18n/over-english';
import type { TourDef, TourStep } from './types';

export interface TourUiText {
  optOut: string;
  optOutHint: string;
  next: string;
  back: string;
  done: string;
  close: string;
  /** "3 of 8": the position of a step in the run it belongs to. */
  progress: (index: number, total: number) => string;
}

export interface TourText {
  ui: TourUiText;
  steps: (def: TourDef, steps: TourStep[]) => TourStep[];
}

type StepTexts = Record<string, Record<string, { title: string; text: string }>>;

/** The `steps` group of messages/en/tours.json: by tour and by the anchor of the step. */
export function tourCatalog(defs: readonly TourDef[]): StepTexts {
  return Object.fromEntries(
    defs.map((def) => [def.id, Object.fromEntries(def.steps.map((s) => [s.anchor, { title: s.title, text: s.text }]))]),
  );
}

export function tourText(messages: Tree, locale: string): TourText {
  const all = messages as unknown as { ui: Record<string, string>; steps: StepTexts };
  const t = createTranslator({ locale: locale as AnyLocaleCode, messages: { ui: all.ui }, namespace: 'ui' }) as unknown as (key: string, values?: Record<string, string>) => string;
  return {
    ui: {
      optOut: t('optOut'),
      optOutHint: t('optOutHint'),
      next: t('next'),
      back: t('back'),
      done: t('done'),
      close: t('close'),
      progress: (index, total) => t('progress', { index: String(index), total: String(total) }),
    },
    steps: (def, steps) => steps.map((s) => ({ ...s, ...all.steps[def.id]?.[s.anchor] })),
  };
}

/** Downloaded with the runner, when a tour is about to run. */
export async function loadTourText(locale: string): Promise<TourText> {
  const english = (await import('../../messages/en/tours.json')).default as Tree;
  if (locale === 'en') return tourText(english, locale);
  const own = await import(`../../messages/${locale}/tours.json`).then((m) => m.default, () => undefined);
  return tourText(overEnglish(english, own), locale);
}
