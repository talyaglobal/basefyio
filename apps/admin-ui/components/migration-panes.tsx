'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { clampPaneSize, defaultConsoleSize, nudgePaneSize } from '@/lib/migration-panes';

const LEFT_DEFAULT = 50;
const LEFT_MIN = 28;
const LEFT_MAX = 72;
const CONSOLE_MIN = 140;
/** The console never takes more than this share of the work area, so the panes above stay usable. */
const CONSOLE_MAX_SHARE = 0.7;

/**
 * The migration work area: source on the left, target on the right, the start
 * control between them and the console along the bottom. From `mig` up the two
 * splitters drag (or move with the arrow keys; Home resets) within minimum
 * sizes; below the `mig` screen (tailwind.config.ts: wide and tall viewports) everything stacks in normal flow in the order source,
 * start, target, console (the dialog scrolls as a whole; nothing here may shrink
 * to the dialog height or the console would overlap the source). Sizes live in this component's state only.
 * The console starts at a quarter of the work area until the user drags it.
 */
export function MigrationPanes({
  source,
  start,
  target,
  console: consolePane,
}: {
  source: React.ReactNode;
  start: React.ReactNode;
  target: React.ReactNode;
  console: React.ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState(LEFT_DEFAULT);
  /** null = not dragged yet: the console follows its default share of the work area. */
  const [consoleDragged, setConsoleDragged] = useState<number | null>(null);
  const [areaH, setAreaH] = useState(0);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setAreaH(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const defaultConsole = defaultConsoleSize(areaH, CONSOLE_MIN, CONSOLE_MAX_SHARE);
  const consolePx = consoleDragged ?? defaultConsole;
  const setConsolePx = setConsoleDragged;

  const consoleMax = useCallback(() => {
    const h = rootRef.current?.clientHeight ?? 0;
    return h > 0 ? Math.max(CONSOLE_MIN, Math.round(h * CONSOLE_MAX_SHARE)) : 600;
  }, []);

  function dragVertical(e: React.PointerEvent<HTMLDivElement>) {
    const row = rowRef.current;
    if (!row || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const rect = row.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      setLeftPct(clampPaneSize(((ev.clientX - rect.left) / rect.width) * 100, LEFT_MIN, LEFT_MAX));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  function dragHorizontal(e: React.PointerEvent<HTMLDivElement>) {
    const root = rootRef.current;
    if (!root || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const rect = root.getBoundingClientRect();
    const max = consoleMax();
    const move = (ev: PointerEvent) => {
      setConsolePx(clampPaneSize(rect.bottom - ev.clientY, CONSOLE_MIN, max));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  const separatorClass =
    'hidden touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring mig:flex';

  return (
    <div
      ref={rootRef}
      className="flex shrink-0 flex-col gap-3 mig:min-h-0 mig:flex-1 mig:shrink mig:gap-0"
      style={{ '--mig-left': `${leftPct}%`, '--mig-console': `${consolePx}px` } as React.CSSProperties}
    >
      <div ref={rowRef} className="flex shrink-0 flex-col gap-3 mig:min-h-0 mig:flex-1 mig:shrink mig:flex-row mig:gap-0 mig:pb-1">
        <div className="min-w-0 mig:basis-[var(--mig-left)] mig:shrink-0 mig:overflow-y-auto mig:pr-1">{source}</div>
        <div className="relative flex shrink-0 items-center justify-center mig:w-40">
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the source and target panes"
            aria-valuemin={LEFT_MIN}
            aria-valuemax={LEFT_MAX}
            aria-valuenow={Math.round(leftPct)}
            tabIndex={0}
            onPointerDown={dragVertical}
            onDoubleClick={() => setLeftPct(LEFT_DEFAULT)}
            onKeyDown={(e) => {
              const next = nudgePaneSize(e.key, leftPct, { step: 2, min: LEFT_MIN, max: LEFT_MAX, reset: LEFT_DEFAULT, decrease: 'ArrowLeft', increase: 'ArrowRight' });
              if (next !== null) {
                e.preventDefault();
                setLeftPct(next);
              }
            }}
            className={cn(separatorClass, 'absolute inset-y-0 left-1/2 w-3 -translate-x-1/2 cursor-col-resize justify-center')}
          >
            <span className="h-full w-px bg-border" aria-hidden />
          </div>
          <div className="relative z-10 w-full mig:w-auto">{start}</div>
        </div>
        <div className="min-w-0 mig:flex-1 mig:overflow-y-auto mig:pl-1">{target}</div>
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the console"
        aria-valuemin={CONSOLE_MIN}
        aria-valuemax={consoleMax()}
        aria-valuenow={consolePx}
        tabIndex={0}
        onPointerDown={dragHorizontal}
        onDoubleClick={() => setConsolePx(null)}
        onKeyDown={(e) => {
          const next = nudgePaneSize(e.key, consolePx, { step: 24, min: CONSOLE_MIN, max: consoleMax(), reset: defaultConsole, decrease: 'ArrowDown', increase: 'ArrowUp' });
          if (next !== null) {
            e.preventDefault();
            setConsolePx(next);
          }
        }}
        className={cn(separatorClass, 'h-3 shrink-0 cursor-row-resize items-center')}
      >
        <span className="h-px w-full bg-border" aria-hidden />
      </div>
      <div className="flex h-64 min-h-48 max-h-80 shrink-0 flex-col overflow-y-auto mig:h-[var(--mig-console)] mig:max-h-none mig:min-h-0 mig:overflow-visible">{consolePane}</div>
    </div>
  );
}
