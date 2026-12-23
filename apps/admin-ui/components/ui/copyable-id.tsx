'use client';
import * as React from 'react';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { shortId } from '@/lib/format';

/** A long id shortened for a table cell (UUID: first 8 characters); click copies the full value. */
export function CopyableId({ value, label = 'ID', className }: { value: string | null | undefined; label?: string; className?: string }) {
  const t = useTranslations('common.copy');
  const [done, setDone] = React.useState(false);
  if (!value) return <span className="text-muted-foreground">—</span>;
  async function copy() {
    try {
      await navigator.clipboard.writeText(value as string);
      setDone(true);
      toast.success(t('done', { label }));
      setTimeout(() => setDone(false), 1600);
    } catch {
      toast.error(t('failedClipboard'));
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={t('clickToCopy', { value })}
      aria-label={t('copyValue', { label, value })}
      className={cn('inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline', className)}
    >
      {shortId(value)}
      {done && <Check className="size-3 text-success" aria-hidden />}
    </button>
  );
}
