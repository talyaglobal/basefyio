import { describe, expect, it } from 'vitest';
import { clampPaneSize, defaultConsoleSize, nudgePaneSize } from '../migration-panes';

describe('defaultConsoleSize', () => {
  it('is a quarter of the work area', () => {
    expect(defaultConsoleSize(800, 140, 0.7)).toBe(200);
    expect(defaultConsoleSize(720, 140, 0.7)).toBe(180);
  });
  it('never goes under the minimum', () => {
    expect(defaultConsoleSize(400, 140, 0.7)).toBe(140);
  });
  it('is the minimum while the area is unmeasured', () => {
    expect(defaultConsoleSize(0, 140, 0.7)).toBe(140);
    expect(defaultConsoleSize(Number.NaN, 140, 0.7)).toBe(140);
  });
  it('never takes more than the max share', () => {
    expect(defaultConsoleSize(1000, 140, 0.7, 0.9)).toBe(700);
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
