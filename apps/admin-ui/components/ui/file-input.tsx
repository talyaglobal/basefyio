'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * A file field in the language of the interface: the browser writes its own "Choose file" in the language of the
 * browser. The real input stays, out of sight, and keeps the keyboard, the label (`id`) and screen readers.
 * Its owner knows the file: `fileName` is empty while there is none.
 */
export const FileInput = React.forwardRef<
  HTMLInputElement,
  Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'> & { id: string; fileName: string; className?: string }
>(function FileInput({ id, fileName, className, ...props }, ref) {
  const t = useTranslations('common.ui');
  return (
    <div className={cn('relative', className)}>
      <input
        {...props}
        ref={ref}
        id={id}
        type="file"
        className="peer sr-only"
        onClick={(e) => {
          // The owner dropped the file: the same one can be chosen again.
          if (!fileName) e.currentTarget.value = '';
        }}
      />
      <label
        htmlFor={id}
        className="flex h-control w-full cursor-pointer items-center gap-3 rounded-sm border border-input bg-background px-3 text-body-sm shadow-soft-sm ring-offset-background peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-50"
      >
        <span className="shrink-0 font-medium">{t('chooseFile')}</span>
        <span className="min-w-0 truncate text-muted-foreground" aria-live="polite">{fileName || t('noFile')}</span>
      </label>
    </div>
  );
});
