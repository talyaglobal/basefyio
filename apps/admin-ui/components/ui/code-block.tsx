'use client';
import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

/** `what` is the name of the copied thing, in the reader's language. */
export function useCopy(text: string, what: string) {
  const t = useTranslations('common.copy');
  const [done, setDone] = React.useState(false);
  return [done, async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); toast.success(t('done', { label: what })); setTimeout(() => setDone(false), 1600); }
    catch { toast.error(t('failed'), { description: t('failedHint') }); }
  }] as const;
}

/** CodeBlock with language label + copy button. font-mono text-code. */
export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const t = useTranslations('common.copy');
  const [done, copy] = useCopy(code, t('code'));
  return (
    <div className="overflow-hidden rounded-md border bg-subtle">
      <div className="flex items-center justify-between border-b bg-subtle py-1.5 pl-3.5 pr-1.5">
        <span className="text-caption font-normal text-muted-foreground">{lang}</span>
        <button type="button" onClick={copy} aria-label={t('copyCode')} className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-caption text-muted-foreground hover:bg-muted hover:text-foreground">
          {done ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}{done ? t('copied') : t('copy')}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-mono-sm"><code>{code}</code></pre>
    </div>
  );
}
