// lib/ripple.ts — the Material pointer ripple, without React (components/ui/state-layer.tsx wires it).
// A ripple starts only on a primary pointer press over an enabled `.md-state` element, never from the
// keyboard (the focus state layer covers that) and never under prefers-reduced-motion.

/** The class that gives an element the M3 state layer (and makes it a ripple target). */
export const STATE_LAYER_CLASS = 'md-state';

export interface RipplePress {
  /** PointerEvent.button: 0 is the primary button (or a touch / pen contact). */
  button: number;
  /** PointerEvent.isPrimary: false for the second finger of a multi-touch. */
  isPrimary?: boolean;
  disabled: boolean;
  reducedMotion: boolean;
}

/** Whether a press should start a ripple. */
export function shouldRipple({ button, isPrimary = true, disabled, reducedMotion }: RipplePress): boolean {
  return button === 0 && isPrimary && !disabled && !reducedMotion;
}

export interface RippleGeometry {
  /** Press point relative to the element, in px. */
  x: number;
  y: number;
  /** Radius that reaches the farthest corner from the press point, in px. */
  r: number;
}

/** Centre and radius of the ripple for a press at (clientX, clientY) inside `rect`. */
export function rippleGeometry(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): RippleGeometry {
  const x = Math.min(Math.max(clientX - rect.left, 0), rect.width);
  const y = Math.min(Math.max(clientY - rect.top, 0), rect.height);
  const dx = Math.max(x, rect.width - x);
  const dy = Math.max(y, rect.height - y);
  return { x: Math.round(x), y: Math.round(y), r: Math.ceil(Math.hypot(dx, dy)) };
}

/** True when the element (or a disabled ancestor fieldset) cannot be pressed. */
export function isDisabledTarget(el: Element): boolean {
  if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled')) return true;
  if ((el as HTMLButtonElement).disabled === true) return true;
  return Boolean(el.closest('fieldset[disabled]'));
}

/** Restarts the ripple animation on `el` from the press point (sets the CSS variables and data-md-ripple). */
export function startRipple(el: HTMLElement, clientX: number, clientY: number): RippleGeometry {
  const g = rippleGeometry(el.getBoundingClientRect(), clientX, clientY);
  el.style.setProperty('--md-ripple-x', `${g.x}px`);
  el.style.setProperty('--md-ripple-y', `${g.y}px`);
  el.style.setProperty('--md-ripple-r', `${g.r}px`);
  el.removeAttribute('data-md-ripple');
  // Reading layout restarts the CSS animation when the attribute comes back.
  void el.offsetWidth;
  el.setAttribute('data-md-ripple', '');
  return g;
}
