'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowDownToLine, Copy, Eraser, Pause } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { consoleToText, formatConsoleTime, levelTag, type ConsoleLine } from '@/lib/migration-console';

const LEVEL_CLASS: Record<ConsoleLine['level'], string> = {
  info: 'text-foreground',
  step: 'font-semibold text-foreground',
  success: 'text-success-text',
  warn: 'text-warning-text',
  error: 'text-danger-text',
};

/** Distance from the bottom (px) that still counts as "at the end". */
const STICK_THRESHOLD = 24;

/**
 * The migration console: a timestamped live log. It follows new lines while the
 * reader is at the end; scrolling up pauses that until "Jump to latest". Lines
 * are announced politely (role="log"). Copy and clear act on what is shown,
 * which has already been redacted.
 */
export function MigrationConsoleLog({
  lines,
  onClear,
  headingId,
  busy,
  className,
  children,
}: {
  lines: readonly ConsoleLine[];
  onClear: () => void;
  headingId: string;
  /** A run is streaming: clearing is still allowed, it only empties the view. */
  busy?: boolean;
  className?: string;
  /** Shown between the toolbar and the log (progress bar, result panel). */
  children?: React.ReactNode;
}) {
  const t = useTranslations('migration.consoleLog');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  const toEnd = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    if (!pausedRef.current) toEnd();
  }, [lines, toEnd]);

  // A cleared log has nothing to pause on.
  useEffect(() => {
    if (lines.length === 0) setPaused(false);
  }, [lines.length]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD;
    if (atEnd === pausedRef.current) setPaused(!atEnd);
  }

  async function copyLog() {
    try {
      await navigator.clipboard.writeText(consoleToText(lines));
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  return (
    <div className={cn('flex min-h-0 flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="text-sm font-semibold">{t('title')}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {busy ? t('linesLive', { count: lines.length }) : t('lines', { count: lines.length })}
        </span>
        {paused && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Pause className="h-3 w-3" aria-hidden />
            {t('paused')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {paused && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setPaused(false);
                toEnd();
              }}
            >
              <ArrowDownToLine aria-hidden />
              {t('jumpToLatest')}
            </Button>
          )}
          <Button type="button" variant="ghost" size="xs" onClick={copyLog} disabled={lines.length === 0}>
            <Copy aria-hidden />
            {t('copy')}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onClear} disabled={lines.length === 0}>
            <Eraser aria-hidden />
            {t('clear')}
          </Button>
        </div>
      </div>
      {children}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-labelledby={headingId}
        // Focusable so a keyboard can scroll it.
        tabIndex={0}
        className="min-h-24 flex-1 overflow-y-auto rounded-md border bg-card p-3 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {lines.length === 0 ? (
          <p className="text-muted-foreground">
            {t('empty')}
          </p>
        ) : (
          <ol className="space-y-0.5">
            {lines.map((line) => (
              <li key={line.id} className="flex gap-3">
                <time dateTime={new Date(line.at).toISOString()} className="shrink-0 text-muted-foreground tabular-nums">
                  {formatConsoleTime(line.at)}
                </time>
                <span className={cn('min-w-0 whitespace-pre-wrap break-words', LEVEL_CLASS[line.level])}>
                  {levelTag(line.level)}
                  {line.text}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
