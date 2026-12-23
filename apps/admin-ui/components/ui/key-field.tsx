'use client';
import * as React from 'react';
import { Copy, Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCopy } from './code-block';

/** KeyField: masked by default, reveal auto-hides after 30 s, copy fires a toast. `secret` adds reveal. */
export function KeyField({ label, value, secret, badge }: { label: string; value: string; secret?: boolean; badge?: React.ReactNode }) {
  const t = useTranslations('common.copy');
  const [shown, setShown] = React.useState(!secret);
  const [, copy] = useCopy(value, label);
  React.useEffect(() => { if (!secret || !shown) return; const timer = setTimeout(() => setShown(false), 30_000); return () => clearTimeout(timer); }, [shown, secret]);
  const btn = 'inline-flex h-full w-control items-center justify-center border-l border-input text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-2 text-body-sm font-medium">{label}{badge}</span>
      <div className="flex h-control items-center overflow-hidden rounded-sm border border-input bg-subtle">
        <code className="min-w-0 flex-1 truncate px-2.5 font-mono text-mono-sm" style={{ letterSpacing: shown ? 0 : '0.1em' }}>{shown ? value : '•'.repeat(24)}</code>
        {secret && <button type="button" className={btn} aria-pressed={shown} aria-label={t(shown ? 'hide' : 'reveal', { label })} onClick={() => setShown(s => !s)}>{shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button>}
        <button type="button" className={btn} aria-label={t('copyLabel', { label })} onClick={copy}><Copy className="size-3.5" /></button>
      </div>
    </div>
  );
}
