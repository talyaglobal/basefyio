'use client';

import { useState } from 'react';
import { Circle, PanelLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SidebarMode } from '@/lib/sidebar-mode';

const OPTIONS: { mode: SidebarMode; label: string }[] = [
  { mode: 'open', label: 'Expanded' },
  { mode: 'collapsed', label: 'Collapsed' },
  { mode: 'auto', label: 'Expand on hover' },
];

/** One icon button at the bottom of a sidebar; its menu picks Expanded, Collapsed or Expand on hover. */
export function SidebarControl({
  mode,
  onModeChange,
}: {
  mode: SidebarMode;
  onModeChange: (m: SidebarMode) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Sidebar control"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Sidebar control"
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
            aria-label="Sidebar control"
            className="absolute bottom-full left-0 z-50 mb-2 w-56 rounded-lg border bg-card shadow-float"
          >
            <p className="border-b px-4 py-2.5 text-sm text-muted-foreground">Sidebar control</p>
            <div className="p-1.5">
              {OPTIONS.map((o) => (
                <Button
                  key={o.mode}
                  type="button"
                  variant="ghost"
                  role="menuitemradio"
                  aria-checked={mode === o.mode}
                  onClick={() => {
                    onModeChange(o.mode);
                    setOpen(false);
                  }}
                  className="w-full justify-start gap-3 px-3 font-normal"
                >
                  <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                    {mode === o.mode && <Circle className="size-2 fill-current" />}
                  </span>
                  {o.label}
                </Button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
