'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { clampPaneSize, consoleMaxSize, nudgePaneSize } from '@/lib/migration-panes';

const LEFT_DEFAULT = 50;
const LEFT_MIN = 28;
const LEFT_MAX = 72;
const CONSOLE_MIN = 140;
/** The row's bottom padding (pb-1) plus the console splitter (h-3), in px. */
const PANE_GAPS = 16;

/**
 * The migration work area: source on the left, target on the right, the start
 * control between them and the console along the bottom. From `mig` up the two
 * splitters drag (or move with the arrow keys; Home resets) within minimum
 * sizes; below the `mig` screen (tailwind.config.ts: wide and tall viewports) everything stacks in normal flow in the order source,
 * start, target, console (the dialog scrolls as a whole; nothing here may shrink
 * to the dialog height or the console would overlap the source). Sizes live in this component's state only.
 *
 * On the `mig` screen the source pane always gets the full height of its content (measured, the
 * --mig-source-h variable): the row never gets shorter than that, and the work area never shorter
 * than the source plus the console's minimum, so the dialog scrolls as a whole instead of clipping
 * the source. Until the console is dragged it takes about a quarter of the area and gives way to the
 * source; the target pane scrolls on its own (its table list can be long).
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
  const t = useTranslations('migration.panes');
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState(LEFT_DEFAULT);
  /** null = not dragged yet: the console takes its share of the area and gives way to the source. */
  const [consoleDragged, setConsoleDragged] = useState<number | null>(null);
  const [sourceH, setSourceH] = useState(0);
  const [consoleH, setConsoleH] = useState(CONSOLE_MIN);

  useEffect(() => {
    const src = sourceRef.current;
    const con = consoleRef.current;
    if (!src || !con || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      setSourceH(src.offsetHeight);
      setConsoleH(con.offsetHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(src);
    ro.observe(con);
    return () => ro.disconnect();
  }, []);

  const consolePx = consoleDragged ?? consoleH;
  const setConsolePx = setConsoleDragged;

  const consoleMax = useCallback(
    () => consoleMaxSize(rootRef.current?.clientHeight ?? 0, sourceRef.current?.offsetHeight ?? 0, PANE_GAPS, CONSOLE_MIN),
    [],
  );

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
      className="flex shrink-0 flex-col gap-3 mig:min-h-[calc(var(--mig-source-h)+16px+var(--mig-console-min))] mig:flex-1 mig:shrink mig:gap-0"
      style={
        {
          '--mig-left': `${leftPct}%`,
          '--mig-console': `${consolePx}px`,
          '--mig-console-min': `${consoleDragged ?? CONSOLE_MIN}px`,
          '--mig-source-h': `${sourceH}px`,
        } as React.CSSProperties
      }
    >
      <div
        ref={rowRef}
        className={cn(
          'flex shrink-0 flex-col gap-3 mig:min-h-[calc(var(--mig-source-h)+4px)] mig:flex-row mig:gap-0 mig:pb-1',
          consoleDragged === null ? 'mig:flex-[3_1_0%]' : 'mig:flex-1',
        )}
      >
        {/* The source sizes the row: it is in flow and never scrolls on its own. */}
        <div className="min-w-0 mig:basis-[var(--mig-left)] mig:shrink-0 mig:pr-1">
          <div ref={sourceRef}>{source}</div>
        </div>
        <div className="relative flex shrink-0 items-center justify-center mig:w-40">
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('resizeColumns')}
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
        {/* The target scrolls inside the row (out of flow on mig), so a long table list never makes the row taller. */}
        <div className="min-w-0 mig:relative mig:flex-1">
          <div className="mig:absolute mig:inset-0 mig:overflow-y-auto mig:pl-1">{target}</div>
        </div>
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('resizeConsole')}
        aria-valuemin={CONSOLE_MIN}
        aria-valuemax={consoleMax()}
        aria-valuenow={consolePx}
        tabIndex={0}
        onPointerDown={dragHorizontal}
        onDoubleClick={() => setConsolePx(null)}
        onKeyDown={(e) => {
          if (e.key === 'Home') {
            e.preventDefault();
            setConsolePx(null);
            return;
          }
          const next = nudgePaneSize(e.key, consolePx, { step: 24, min: CONSOLE_MIN, max: consoleMax(), reset: consolePx, decrease: 'ArrowDown', increase: 'ArrowUp' });
          if (next !== null) {
            e.preventDefault();
            setConsolePx(next);
          }
        }}
        className={cn(separatorClass, 'h-3 shrink-0 cursor-row-resize items-center')}
      >
        <span className="h-px w-full bg-border" aria-hidden />
      </div>
      <div
        ref={consoleRef}
        className={cn(
          'flex h-64 min-h-48 max-h-80 shrink-0 flex-col overflow-y-auto mig:max-h-none mig:overflow-visible',
          consoleDragged === null
            ? 'mig:h-auto mig:min-h-[140px] mig:flex-[1_1_0%]'
            : 'mig:h-[var(--mig-console)] mig:min-h-0 mig:flex-none',
        )}
      >
        {consolePane}
      </div>
    </div>
  );
}
