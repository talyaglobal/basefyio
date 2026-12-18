import { describe, expect, it } from 'vitest';
import { clampPaneSize, consoleMaxSize, nudgePaneSize } from '../migration-panes';

describe('consoleMaxSize', () => {
  it('leaves the source pane its full content height', () => {
    expect(consoleMaxSize(700, 540, 16, 140)).toBe(144);
    expect(consoleMaxSize(1000, 540, 16, 140)).toBe(444);
  });
  it('never goes under the minimum, even when the source needs more than the area', () => {
    expect(consoleMaxSize(600, 562, 16, 140)).toBe(140);
  });
  it('is the minimum while the area is unmeasured', () => {
    expect(consoleMaxSize(0, 540, 16, 140)).toBe(140);
    expect(consoleMaxSize(Number.NaN, 540, 16, 140)).toBe(140);
  });
  it('treats an unmeasured source as empty', () => {
    expect(consoleMaxSize(500, Number.NaN, 16, 140)).toBe(484);
  });
});

describe('clampPaneSize and nudgePaneSize', () => {
  it('clamps and steps', () => {
    expect(clampPaneSize(10, 28, 72)).toBe(28);
    expect(clampPaneSize(99, 28, 72)).toBe(72);
    const o = { step: 2, min: 28, max: 72, reset: 50, decrease: 'ArrowLeft', increase: 'ArrowRight' };
    expect(nudgePaneSize('ArrowRight', 50, o)).toBe(52);
    expect(nudgePaneSize('Home', 60, o)).toBe(50);
    expect(nudgePaneSize('x', 50, o)).toBeNull();
  });
});
