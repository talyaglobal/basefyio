'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { BookOpen, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { onDemand } from '@/components/on-demand';
import { ContentLoader } from '@/components/ui/content-loader';
import { SidePanelBackdrop } from '@/components/side-panel-backdrop';
import {
  dockedGuideWidthPx,
  GUIDE_DOCK_VAR,
  GUIDE_PANEL_OPEN_CLASSES,
  GUIDE_PANEL_PX,
  isGuideDocked,
  setGuideWidth,
  useGuidePanelOpen,
  useGuideWidth,
} from '@/lib/guide-panel';
import { resolvePageGuide } from '@/lib/page-guides';

/** The wait inside the panel, whose frame and title are already on screen. */
function GuideLoading() {
  return (
    <div className="flex min-h-0 flex-1">
      <ContentLoader />
    </div>
  );
}

const PageGuide = onDemand({
  load: () => import('@/components/page-guide').then((m) => m.PageGuide),
  messages: { pageGuide: (locale) => import(`../messages/${locale}/pageGuide.json`) },
  loading: GuideLoading,
});

const AdminPageGuide = onDemand({
  load: () => import('@/components/console/admin-page-guide').then((m) => m.AdminPageGuide),
  messages: {
    pageGuide: (locale) => import(`../messages/${locale}/pageGuide.json`),
    consoleGuide: (locale) => import(`../messages/${locale}/consoleGuide.json`),
  },
  loading: GuideLoading,
});

/** The closed-rail entry: "Guide" written vertically above the "AI" one, in the same strip. */
export function GuideRailButton() {
  const t = useTranslations('shell.guide');
  const [open, setOpen] = useGuidePanelOpen();
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      title={t(open ? 'hide' : 'show')}
      className={`mb-3 h-auto flex-col gap-2 p-2 max-md:hidden ${open ? 'bg-accent/60' : ''}`}
    >
      <BookOpen className="h-4 w-4 text-primary" aria-hidden />
      <span className="text-xs font-semibold text-muted-foreground" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
        {t('rail')}
      </span>
    </Button>
  );
}

/** A small header button for the open AI panel, where the rail is not shown. */
export function GuideHeaderButton() {
  const t = useTranslations('shell.guide');
  const [open, setOpen] = useGuidePanelOpen();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      title={t(open ? 'hide' : 'show')}
      aria-label={t(open ? 'hide' : 'show')}
      className={open ? 'bg-accent/60' : ''}
    >
      <BookOpen className="h-3.5 w-3.5" />
    </Button>
  );
}

/** What the current page is for, in a panel of its own beside the AI panel. */
export function PageGuidePanel() {
  const t = useTranslations('shell.guide');
  const [open, setOpen] = useGuidePanelOpen();
  const pathname = usePathname() ?? '';
  const width = useGuideWidth();
  const [viewport, setViewport] = useState(0);

  useEffect(() => {
    const sync = () => setViewport(window.innerWidth);
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  const docked = viewport > 0 && isGuideDocked(viewport);

  // Fixed elements elsewhere (the What's New card) stay clear of a docked guide, like they do for the AI panel.
  useEffect(() => {
    const root = document.documentElement;
    if (open && docked) root.style.setProperty(GUIDE_DOCK_VAR, `${dockedGuideWidthPx(width, viewport)}px`);
    else root.style.removeProperty(GUIDE_DOCK_VAR);
    return () => {
      root.style.removeProperty(GUIDE_DOCK_VAR);
    };
  }, [open, docked, width, viewport]);

  if (!open) return null;
  return (
    <>
      {/* Below 1024 px the guide is a drawer over the page: the backdrop shows that and closes it (the guide is hidden below md). */}
      <SidePanelBackdrop onClose={() => setOpen(false)} className="z-30 max-md:hidden" />
    <aside
      data-tour="shell-guide"
      aria-label={t('title')}
      style={{ '--guide-w': `${width}px` } as React.CSSProperties}
      className={GUIDE_PANEL_OPEN_CLASSES}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('resize')}
        title={t('resizeHint')}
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
        onDoubleClick={() => setGuideWidth(GUIDE_PANEL_PX)}
      />
      <div className="flex shrink-0 items-center gap-2.5 border-b px-3 py-2.5">
        <div className="flex h-6 w-6 items-center justify-center rounded-md border bg-muted">
          <BookOpen className="h-3.5 w-3.5 text-foreground" />
        </div>
        <p className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold">{t('title')}</p>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => setOpen(false)} title={t('hide')} aria-label={t('hide')}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {resolvePageGuide(pathname).id === 'admin' ? <AdminPageGuide /> : <PageGuide asTab />}
    </aside>
    </>
  );
}
