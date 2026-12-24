'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, Download, FileText, Loader2, Maximize2, Presentation, ScrollText, StickyNote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { collectPlaceholders, type Deck, type ExportFormat } from '@/lib/decks/schema';
import { formatDateInputValue } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ScaledStage, SlideCanvas } from './slide-view';

const FORMATS: Array<{ id: ExportFormat; label: string; icon: typeof FileText }> = [
  // i18n-lint-disable-next-line -- product name and file extension
  { id: 'pptx', label: 'PowerPoint (.pptx)', icon: Presentation },
  // i18n-lint-disable-next-line -- product name and file extension
  { id: 'docx', label: 'Word (.docx)', icon: FileText },
  // i18n-lint-disable-next-line -- format name and file extension
  { id: 'pdf', label: 'PDF (.pdf)', icon: ScrollText },
];

/** Read `?slide=N` (1-based) from the address bar. */
function slideFromUrl(count: number): number {
  if (typeof window === 'undefined') return 0;
  const n = Number(new URLSearchParams(window.location.search).get('slide'));
  return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : 0;
}

export function DeckViewer({ deck, actions }: { deck: Deck; actions?: ReactNode }) {
  const text = useTranslations('consoleDecks.viewer');
  const count = deck.slides.length;
  const [index, setIndex] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const gaps = collectPlaceholders(deck).length;

  useEffect(() => setIndex(slideFromUrl(count)), [count]);

  const go = useCallback(
    (next: number) => {
      const i = Math.max(0, Math.min(count - 1, next));
      setIndex(i);
      const url = new URL(window.location.href);
      url.searchParams.set('slide', String(i + 1));
      window.history.replaceState(window.history.state, '', url);
    },
    [count],
  );

  // Keep the current thumbnail in view.
  useEffect(() => {
    railRef.current?.querySelector(`[data-slide="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      stageRef.current?.requestFullscreen().catch(() => toast.error(text('noFullscreen')));
    }
  }, [text]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (['ArrowRight', 'PageDown', ' '].includes(e.key)) {
        e.preventDefault();
        go(index + 1);
      } else if (['ArrowLeft', 'PageUp'].includes(e.key)) {
        e.preventDefault();
        go(index - 1);
      } else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(count - 1);
      else if (e.key === 'f') toggleFullscreen();
      else if (e.key === 'n') setShowNotes((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index, count, toggleFullscreen]);

  async function exportAs(format: ExportFormat) {
    setExporting(format);
    try {
      // The exporters and their libraries load only now, on click.
      const { downloadDeck } = await import('@/lib/decks/export/download');
      const name = await downloadDeck(deck, format);
      toast.success(text('exported', { name }));
    } catch (err) {
      toast.error(text('exportFailed', { message: (err as Error).message || text('unknownError') }));
    } finally {
      setExporting(null);
    }
  }

  const slide = deck.slides[index] ?? deck.slides[0];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>
            {text('version', { version: deck.version, date: formatDateInputValue(deck.updatedAt) || deck.updatedAt })}
          </span>
          {gaps > 0 && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              {text('openInputs', { count: gaps })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <Button variant="outline" size="sm" onClick={() => setShowNotes((v) => !v)} aria-pressed={showNotes}>
            <StickyNote className="mr-2 h-3.5 w-3.5" />
            {showNotes ? text('hideNotes') : text('notes')}
          </Button>
          <Button variant="outline" size="sm" onClick={toggleFullscreen}>
            <Maximize2 className="mr-2 h-3.5 w-3.5" />
            {text('present')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" disabled={exporting !== null}>
                {exporting ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-2 h-3.5 w-3.5" />}
                {text('export')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{text('downloadAs')}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {FORMATS.map((f) => (
                <DropdownMenuItem key={f.id} onSelect={() => exportAs(f.id)}>
                  <f.icon className="mr-2 h-4 w-4" />
                  {f.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[180px_minmax(0,1fr)]">
        <div ref={railRef} className="order-2 flex gap-2 overflow-x-auto pb-1 lg:order-1 lg:max-h-[75vh] lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden lg:pr-1">
          {deck.slides.map((s, i) => (
            <button
              key={s.id}
              data-slide={i}
              onClick={() => go(i)}
              className={cn(
                'w-40 shrink-0 overflow-hidden rounded-md border text-left transition lg:w-full',
                i === index ? 'ring-2 ring-primary' : 'opacity-80 hover:opacity-100',
              )}
              aria-label={text('slide', { number: String(i + 1), title: s.title })}
              aria-current={i === index ? 'true' : undefined}
            >
              <ScaledStage>
                <SlideCanvas deck={deck} slide={s} index={i} />
              </ScaledStage>
              <div className="truncate border-t bg-card px-1.5 py-1 text-[11px] text-muted-foreground">
                {i + 1}. {s.title}
              </div>
            </button>
          ))}
        </div>

        <div className="order-1 min-w-0 space-y-3 lg:order-2">
          <div
            ref={stageRef}
            className={cn('overflow-hidden rounded-lg border bg-card shadow-sm', fullscreen && 'flex items-center justify-center rounded-none border-0 bg-black')}
            onClick={fullscreen ? () => go(index + 1) : undefined}
          >
            <ScaledStage fit={fullscreen} className={fullscreen ? 'h-screen w-screen' : undefined}>
              <SlideCanvas deck={deck} slide={slide} index={index} />
            </ScaledStage>
          </div>
          <div className="flex items-center justify-between">
            <Button variant="ghost" size="sm" onClick={() => go(index - 1)} disabled={index === 0}>
              <ChevronLeft className="mr-1 h-4 w-4" />
              {text('previous')}
            </Button>
            <span className="text-sm tabular-nums text-muted-foreground">
              {index + 1} / {count}
            </span>
            <Button variant="ghost" size="sm" onClick={() => go(index + 1)} disabled={index === count - 1}>
              {text('next')}
              <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
          {showNotes && (
            <div className="rounded-lg border bg-card p-4 text-sm">
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{text('speakerNotes')}</div>
              <p className="whitespace-pre-wrap">{slide.notes || text('noNotes')}</p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {text('keys')}
          </p>
        </div>
      </div>
    </div>
  );
}
