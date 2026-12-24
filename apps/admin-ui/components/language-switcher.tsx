'use client';

// The language menu in its shapes. All of them render nothing while the surface has one
// language, and list the native names only while open: a name on screen downloads the font subset of
// its script (one visible Cyrillic or Devanagari label would do that on every page).
import { useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Check, ChevronDown, Languages } from 'lucide-react';
import type { LanguageDropdownProps } from '@/components/language-dropdown';
import { Button } from '@/components/ui/button';
import { nativeName, useLanguage } from '@/lib/i18n/use-language';
import { cn } from '@/lib/utils';

// The Radix menu is about 19 KB gzipped that the sign-in pages do not load otherwise, so it is fetched
// only where there is a language to choose.
const LanguageDropdown = dynamic(() => import('@/components/language-dropdown').then((m) => m.LanguageDropdown));

/** A button that opens the list: the sign-in pages, the console and the account page. */
export function LanguageSwitcher(props: LanguageDropdownProps) {
  return useLanguage().enabled.length < 2 ? null : <LanguageDropdown {...props} />;
}

/**
 * The compact button of the dashboard's top bar, before the element it is given (the divider beside the
 * account). It shares that element's place, so a bar with one language is exactly the bar without it.
 * Below md the bar has no room to spare and the account menu carries the choice.
 */
export function HeaderLanguageSwitcher({ children }: { children: ReactNode }) {
  if (useLanguage().enabled.length < 2) return children;
  return (
    <>
      <LanguageSwitcher compact className="hidden md:inline-flex" />
      {children}
    </>
  );
}

// The other rows of the account menu: full width, regular weight, small icons.
const ITEM = 'h-9 w-full justify-start rounded-md text-sm font-normal [&_svg]:size-3.5';

/** The entry of the dashboard's account menu. It unfolds in place: that menu closes on a click outside itself. */
export function LanguageMenuItem({ onChosen }: { onChosen: () => void }) {
  const t = useTranslations('common.language');
  const { locale, enabled, chooseLocale } = useLanguage();
  const [open, setOpen] = useState(false);
  if (enabled.length < 2) return null;

  return (
    <div className="border-t p-1">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(ITEM, 'gap-2 px-3')}
      >
        <Languages className="h-3.5 w-3.5" aria-hidden />
        {t('label')}
        <span lang={locale} className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
          {nativeName(locale)}
        </span>
        <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </Button>
      {open && (
        <div role="group" aria-label={t('label')} className="max-h-[min(27rem,calc(100dvh-16rem))] min-h-28 overflow-y-auto">
          {enabled.map((code) => (
            <Button
              key={code}
              type="button"
              variant="ghost"
              lang={code}
              aria-pressed={code === locale}
              onClick={() => {
                onChosen();
                void chooseLocale(code);
              }}
              className={cn(ITEM, 'relative pl-8 pr-3')}
            >
              {code === locale && <Check className="absolute left-3 h-3.5 w-3.5" aria-hidden />}
              {nativeName(code)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The card on the account page. */
export function LanguageSetting() {
  const t = useTranslations('common.language');
  const { enabled } = useLanguage();
  if (enabled.length < 2) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-card p-6">
      <div className="min-w-0 space-y-1">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <Languages className="h-4 w-4" aria-hidden />
          {t('label')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('settingDescription')}</p>
      </div>
      <LanguageSwitcher variant="outline" />
    </div>
  );
}
