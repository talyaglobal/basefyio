'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Circle, PanelLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SidebarMode } from '@/lib/sidebar-mode';

/** Named by the messages `shell.sidebar.<mode>`. */
const OPTIONS: SidebarMode[] = ['open', 'collapsed', 'auto'];

/** One icon button at the bottom of a sidebar; its menu picks Expanded, Collapsed or Expand on hover. */
export function SidebarControl({
  mode,
  onModeChange,
}: {
  mode: SidebarMode;
  onModeChange: (m: SidebarMode) => void;
}) {
  const t = useTranslations('shell.sidebar');
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('label')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('label')}
        onClick={() => setOpen((o) => !o)}
        className="h-8 w-8 text-muted-foreground"
      >
        <PanelLeft className="h-4 w-4" />
      </Button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label={t('label')}
            className="absolute bottom-full left-0 z-50 mb-2 w-max min-w-56 max-w-[calc(100vw-1rem)] rounded-lg border bg-card shadow-float"
          >
            <p className="border-b px-4 py-2.5 text-sm text-muted-foreground">{t('label')}</p>
            <div className="p-1.5">
              {OPTIONS.map((option) => (
                <Button
                  key={option}
                  type="button"
                  variant="ghost"
                  role="menuitemradio"
                  aria-checked={mode === option}
                  onClick={() => {
                    onModeChange(option);
                    setOpen(false);
                  }}
                  className="w-full justify-start gap-3 px-3 font-normal"
                >
                  <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                    {mode === option && <Circle className="size-2 fill-current" />}
                  </span>
                  {t(option)}
                </Button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
