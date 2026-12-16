import { describe, expect, it } from 'vitest';
import { isDisabledTarget, rippleGeometry, shouldRipple } from '../ripple';

describe('shouldRipple', () => {
  it('ripples on a primary pointer press', () => {
    expect(shouldRipple({ button: 0, disabled: false, reducedMotion: false })).toBe(true);
  });
  it('never ripples under prefers-reduced-motion', () => {
    expect(shouldRipple({ button: 0, disabled: false, reducedMotion: true })).toBe(false);
  });
  it('never ripples on a disabled control', () => {
    expect(shouldRipple({ button: 0, disabled: true, reducedMotion: false })).toBe(false);
  });
  it('ignores secondary buttons and the second finger', () => {
    expect(shouldRipple({ button: 2, disabled: false, reducedMotion: false })).toBe(false);
    expect(shouldRipple({ button: 0, isPrimary: false, disabled: false, reducedMotion: false })).toBe(false);
  });
});

describe('rippleGeometry', () => {
  const rect = { left: 100, top: 50, width: 80, height: 32 };
  it('measures the press point inside the element', () => {
    const g = rippleGeometry(rect, 110, 60);
    expect(g.x).toBe(10);
    expect(g.y).toBe(10);
  });
  it('reaches the farthest corner', () => {
    const g = rippleGeometry(rect, 100, 50);
    expect(g.r).toBe(Math.ceil(Math.hypot(80, 32)));
  });
  it('a centre press covers the element', () => {
    const g = rippleGeometry(rect, 140, 66);
    expect(g.r).toBe(Math.ceil(Math.hypot(40, 16)));
  });
  it('clamps a press outside the box', () => {
    const g = rippleGeometry(rect, 500, 0);
    expect(g.x).toBe(80);
    expect(g.y).toBe(0);
  });
});

describe('isDisabledTarget', () => {
  const el = (attrs: Record<string, string>, disabled = false) =>
    ({
      disabled,
      getAttribute: (n: string) => attrs[n] ?? null,
      hasAttribute: (n: string) => n in attrs,
      closest: () => null,
    }) as unknown as Element;
  it('reads disabled, aria-disabled and data-disabled', () => {
    expect(isDisabledTarget(el({}, true))).toBe(true);
    expect(isDisabledTarget(el({ 'aria-disabled': 'true' }))).toBe(true);
    expect(isDisabledTarget(el({ 'data-disabled': '' }))).toBe(true);
    expect(isDisabledTarget(el({}))).toBe(false);
  });
});
