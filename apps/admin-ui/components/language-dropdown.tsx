'use client';

// Loaded on demand by LanguageSwitcher (components/language-switcher.tsx); do not import it directly.
import { useTranslations } from 'next-intl';
import { Check, ChevronDown, Languages } from 'lucide-react';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { nativeName, useLanguage } from '@/lib/i18n/use-language';
import { cn } from '@/lib/utils';

export interface LanguageDropdownProps {
  variant?: 'ghost' | 'outline';
  align?: 'start' | 'end';
  className?: string;
  /** The top bar's button: the short code of the language ("EN", "PT") instead of its name. */
  compact?: boolean;
}

export function LanguageDropdown({
  variant = 'ghost',
  align = 'end',
  className,
  compact = false,
}: LanguageDropdownProps) {
  const t = useTranslations('common.language');
  const { locale, enabled, pending, chooseLocale } = useLanguage();
  const current = nativeName(locale);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={variant}
          className={cn('h-9 shrink-0 gap-2 px-2.5', compact && 'gap-1.5 px-2 text-muted-foreground hover:text-foreground', className)}
          aria-label={t('current', { name: current })}
          aria-busy={pending}
        >
          <Languages className="h-4 w-4" aria-hidden />
          {compact ? (
            <span>{locale.split('-')[0].toUpperCase()}</span>
          ) : (
            <>
              <span lang={locale}>{current}</span>
              <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[11rem] overflow-y-auto"
      >
        <DropdownMenuRadioGroup value={locale} onValueChange={(code) => void chooseLocale(code as AnyLocaleCode)}>
          {enabled.map((code) => (
            <DropdownMenuRadioItem key={code} value={code} lang={code}>
              {code === locale && <Check className="absolute left-2 h-4 w-4" aria-hidden />}
              {nativeName(code)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
