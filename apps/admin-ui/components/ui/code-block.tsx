'use client';
import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';

export function useCopy(text: string, what: string) {
  const [done, setDone] = React.useState(false);
  return [done, async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); toast.success(`${what} copied`); setTimeout(() => setDone(false), 1600); }
    catch { toast.error('Couldn’t copy', { description: 'Select the text and press ⌘C.' }); }
  }] as const;
}

/** CodeBlock with language label + copy button. font-mono text-mono-sm. */
export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [done, copy] = useCopy(code, 'Code');
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b bg-muted/50 py-1.5 pl-3.5 pr-1.5">
        <span className="text-caption font-normal text-muted-foreground">{lang}</span>
        <button type="button" onClick={copy} aria-label="Copy code" className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-caption text-muted-foreground hover:bg-muted hover:text-foreground">
          {done ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}{done ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-mono-sm"><code>{code}</code></pre>
    </div>
  );
}
