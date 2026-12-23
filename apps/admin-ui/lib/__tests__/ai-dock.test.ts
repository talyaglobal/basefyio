import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  AI_DOCK_MIN_VIEWPORT_PX,
  AI_DOCK_VAR,
  AI_PANEL_OPEN_CLASSES,
  getAiPanelOpenSignal,
  isAiPanelDocked,
  publishAiDockWidth,
  setAiPanelOpenSignal,
  subscribeAiPanelOpen,
} from '../ai-dock';

function fakeHost() {
  const vars = new Map<string, string>();
  return {
    vars,
    host: {
      style: {
        setProperty: (k: string, v: string) => void vars.set(k, v),
        removeProperty: (k: string) => vars.delete(k),
      },
    },
  };
}

describe('publishAiDockWidth', () => {
  it('publishes the docked width and clears it on cleanup', () => {
    const { host, vars } = fakeHost();
    const cleanup = publishAiDockWidth(host, 380);
    expect(vars.get(AI_DOCK_VAR)).toBe('380px');
    cleanup();
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
  });

  it('clears the variable when nothing is docked or the width is invalid', () => {
    const { host, vars } = fakeHost();
    publishAiDockWidth(host, 380);
    publishAiDockWidth(host, null);
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
    publishAiDockWidth(host, NaN);
    expect(vars.has(AI_DOCK_VAR)).toBe(false);
  });
});

describe('AI panel overlay below the dock breakpoint', () => {
  it('docks only from 1024 px up', () => {
    expect(isAiPanelDocked(768)).toBe(false);
    expect(isAiPanelDocked(1023)).toBe(false);
    expect(isAiPanelDocked(1024)).toBe(true);
    expect(isAiPanelDocked(1165)).toBe(true);
  });

  it('tells the page guide when the AI panel is open', () => {
    const seen: boolean[] = [];
    const off = subscribeAiPanelOpen(() => seen.push(getAiPanelOpenSignal()));
    setAiPanelOpenSignal(true);
    setAiPanelOpenSignal(true);
    setAiPanelOpenSignal(false);
    off();
    expect(seen).toEqual([true, false]);
  });

  it('keeps the CSS breakpoint in step with the constant and overlays instead of taking width', () => {
    expect(AI_PANEL_OPEN_CLASSES).toContain('lg:w-[var(--ai-w)]');
    expect(AI_PANEL_OPEN_CLASSES).toContain(`max-[${AI_DOCK_MIN_VIEWPORT_PX - 1}px]:fixed`);
    expect(AI_PANEL_OPEN_CLASSES).not.toMatch(/(^|\s)md:w-/);
    expect(AI_DOCK_MIN_VIEWPORT_PX).toBe(1024); // Tailwind's lg screen
  });

  it('does not use the min-[...] variant, which this Tailwind setup does not generate', () => {
    const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');
    expect(read('lib/ai-dock.ts')).not.toMatch(/['" ]min-\[/);
    expect(read('components/side-panel-backdrop.tsx')).not.toMatch(/['" ]min-\[/);
  });
});
