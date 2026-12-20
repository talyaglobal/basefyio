'use client';

import { useEffect, useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import { PageGuide } from '@/components/page-guide';
import { GUIDE_DOCK_VAR, setGuideWidth, useGuidePanelOpen, useGuideWidth } from '@/lib/guide-panel';

/** The closed-rail entry: "Guide" written vertically above the "AI" one, in the same strip. */
export function GuideRailButton() {
  const [open, setOpen] = useGuidePanelOpen();
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      title={open ? 'Hide the page guide' : 'Show the page guide'}
      className={`mb-3 flex flex-col items-center gap-2 rounded-lg p-2 transition-colors hover:bg-accent max-md:hidden ${open ? 'bg-accent/60' : ''}`}
    >
      <BookOpen className="h-4 w-4 text-primary" aria-hidden />
      <span className="text-xs font-semibold text-muted-foreground" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
        Guide
      </span>
    </button>
  );
}

/** A small header button for the open AI panel, where the rail is not shown. */
export function GuideHeaderButton() {
  const [open, setOpen] = useGuidePanelOpen();
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      title={open ? 'Hide the page guide' : 'Show the page guide'}
      aria-label={open ? 'Hide the page guide' : 'Show the page guide'}
      className={`rounded p-1 text-muted-foreground transition-colors hover:bg-accent ${open ? 'bg-accent/60' : ''}`}
    >
      <BookOpen className="h-3.5 w-3.5" />
    </button>
  );
}

/** What the current page is for, in a panel of its own beside the AI panel. */
export function PageGuidePanel() {
  const [open, setOpen] = useGuidePanelOpen();
  const width = useGuideWidth();
  const [docked, setDocked] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1440px)');
    const sync = () => setDocked(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Fixed elements elsewhere (the What's New card) stay clear of a docked guide, like they do for the AI panel.
  useEffect(() => {
    const root = document.documentElement;
    if (open && docked) root.style.setProperty(GUIDE_DOCK_VAR, `${width}px`);
    else root.style.removeProperty(GUIDE_DOCK_VAR);
    return () => {
      root.style.removeProperty(GUIDE_DOCK_VAR);
    };
  }, [open, docked, width]);

  if (!open) return null;
  return (
    <aside
      data-tour="shell-guide"
      aria-label="Page guide"
      style={{ width: `min(100vw, ${width}px)` }}
      className={
        docked
          ? 'relative hidden shrink-0 flex-col border-l bg-card md:flex'
          : 'fixed bottom-0 right-0 top-[var(--header-h,3.5rem)] z-30 hidden flex-col border-l bg-card shadow-float md:flex'
      }
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Drag to resize the page guide"
        title="Drag to resize"
        className="absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize transition-colors hover:bg-primary/40 active:bg-primary/50"
        onPointerDown={(e) => {
          e.preventDefault();
          const handle = e.currentTarget;
          handle.setPointerCapture(e.pointerId);
          const right = handle.parentElement!.getBoundingClientRect().right;
          const move = (ev: PointerEvent) => setGuideWidth(right - ev.clientX, false);
          const up = (ev: PointerEvent) => {
            handle.releasePointerCapture(ev.pointerId);
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('pointerup', up);
            setGuideWidth(right - ev.clientX, true);
          };
          handle.addEventListener('pointermove', move);
          handle.addEventListener('pointerup', up);
        }}
        onDoubleClick={() => setGuideWidth(320)}
      />
      <div className="flex shrink-0 items-center gap-2.5 border-b px-3 py-2.5">
        <div className="flex h-6 w-6 items-center justify-center rounded-md border bg-muted">
          <BookOpen className="h-3.5 w-3.5 text-foreground" />
        </div>
        <p className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold">Page guide</p>
        <button
          type="button"
          onClick={() => setOpen(false)}
          title="Hide the page guide"
          aria-label="Hide the page guide"
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <PageGuide asTab />
    </aside>
  );
}
