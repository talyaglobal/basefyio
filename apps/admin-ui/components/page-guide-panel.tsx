'use client';

import { useEffect } from 'react';
import { BookOpen, X } from 'lucide-react';
import { PageGuide } from '@/components/page-guide';
import { GUIDE_DOCK_VAR, GUIDE_PANEL_PX, useGuidePanelOpen } from '@/lib/guide-panel';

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

  // Fixed elements elsewhere (the What's New card) stay clear of a docked guide, like they do for the AI panel.
  useEffect(() => {
    const docked = open && window.innerWidth >= 1440;
    const root = document.documentElement;
    if (docked) root.style.setProperty(GUIDE_DOCK_VAR, `${GUIDE_PANEL_PX}px`);
    else root.style.removeProperty(GUIDE_DOCK_VAR);
    return () => {
      root.style.removeProperty(GUIDE_DOCK_VAR);
    };
  }, [open]);

  if (!open) return null;
  return (
    <aside
      data-tour="shell-guide"
      aria-label="Page guide"
      className="hidden shrink-0 flex-col border-l bg-card md:flex min-[1440px]:w-80 max-[1439px]:fixed max-[1439px]:bottom-0 max-[1439px]:right-0 max-[1439px]:top-[var(--header-h,3.5rem)] max-[1439px]:z-30 max-[1439px]:w-[min(100vw,20rem)] max-[1439px]:shadow-float"
    >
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
