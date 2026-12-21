import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { AI_DOCK_MIN_VIEWPORT_PX } from '../ai-dock';
import { dockedGuideWidthPx, GUIDE_DOCK_VAR, GUIDE_PANEL_OPEN_CLASSES, isGuideDocked } from '../guide-panel';

describe('the page guide docks like the AI panel', () => {
  it('docks from 1024 px up, not only from 1440 px', () => {
    expect(isGuideDocked(1023)).toBe(false);
    expect(isGuideDocked(1024)).toBe(true);
    expect(isGuideDocked(1165)).toBe(true);
    expect(isGuideDocked(1400)).toBe(true);
  });

  it('takes its own width, capped at 35vw', () => {
    expect(dockedGuideWidthPx(380, 1400)).toBe(380);
    expect(dockedGuideWidthPx(380, 1024)).toBe(358);
    expect(dockedGuideWidthPx(760, 1165)).toBe(408);
  });

  it('uses the lg dock classes and a drawer below it, never min-[...]', () => {
    expect(GUIDE_PANEL_OPEN_CLASSES).toContain('lg:relative');
    expect(GUIDE_PANEL_OPEN_CLASSES).toContain('lg:w-[var(--guide-w)]');
    expect(GUIDE_PANEL_OPEN_CLASSES).toContain(`max-[${AI_DOCK_MIN_VIEWPORT_PX - 1}px]:fixed`);
    expect(GUIDE_PANEL_OPEN_CLASSES).not.toContain('min-[');
    expect(GUIDE_PANEL_OPEN_CLASSES).not.toMatch(/(^|\s)relative(\s|$)/);
    expect(GUIDE_DOCK_VAR).toBe('--guide-dock-w');
  });

  it('keeps min-[...] and the old 1440 px media query out of the panel component', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'components/page-guide-panel.tsx'), 'utf8');
    expect(src).not.toMatch(/['" ]min-\[/);
    expect(src).not.toContain('min-width: 1440px');
  });
});
