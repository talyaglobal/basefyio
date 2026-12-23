'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { LOG_LEVEL_CLASS, formatLogTime, logTimeZoneLabel, type FunctionLogLine } from '@/lib/functions';

/** Log lines, one per row: time, level (written out, not colour alone), message. */
export function LogLines({
  lines,
  empty,
  label,
  className,
  innerRef,
}: {
  lines: FunctionLogLine[];
  empty: string;
  label: string;
  className?: string;
  innerRef?: React.Ref<HTMLDivElement>;
}) {
  const t = useTranslations('functions.logLines');
  // The zone is read after mount so the server render and the first client render match.
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => setZone(logTimeZoneLabel()), []);
  return (
    <>
    {lines.length > 0 && zone && (
      <p className="text-xs text-muted-foreground">{t('timeZone', { zone })}</p>
    )}
    <div
      ref={innerRef}
      role="log"
      aria-live="off"
      aria-label={label}
      tabIndex={0}
      className={cn('h-80 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-mono-sm', className)}
    >
      {lines.length === 0 ? (
        <p className="p-2 text-muted-foreground">{empty}</p>
      ) : (
        lines.map((l, i) => (
          <div key={l.id ?? `${l.ts}-${i}`} className="flex gap-3 whitespace-pre-wrap break-words py-0.5">
            <time dateTime={l.ts} title={`${l.ts} (UTC)`} className="shrink-0 text-muted-foreground">{formatLogTime(l.ts)}</time>
            <span className={cn('w-12 shrink-0 font-semibold uppercase', LOG_LEVEL_CLASS[l.level] ?? 'text-foreground')}>{l.level}</span>
            <span className={cn('min-w-0', l.level === 'error' && 'text-danger-text')}>{l.message}</span>
          </div>
        ))
      )}
    </div>
    </>
  );
}
