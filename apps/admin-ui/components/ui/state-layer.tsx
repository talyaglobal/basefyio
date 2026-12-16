'use client';
// components/ui/state-layer.tsx — Material 3 state layer and pointer ripple.
//
// The state layer is pure CSS: add `STATE_LAYER` (the `md-state` class, app/globals.css) to any
// interactive element and it gets the hover 8% / focus 10% / pressed 10% overlay of its own text
// colour, under its content. Button, Chip, Tabs, menu items, linked badges and interactive cards
// already carry it; no markup, role, name or test id changes.
//
// The ripple needs one listener for the whole app: <RippleRoot /> (mounted once in app/layout.tsx)
// listens for pointerdown on the document and starts the ripple on the nearest `.md-state`
// element. A component that is not under the root can call useRipple() itself.
import * as React from 'react';
import { STATE_LAYER_CLASS, isDisabledTarget, shouldRipple, startRipple } from '@/lib/ripple';

export const STATE_LAYER = STATE_LAYER_CLASS;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Installs the document-wide pointer ripple for `.md-state` elements (pointer only, not keyboard). */
export function useRipple(): void {
  React.useEffect(() => {
    const media = window.matchMedia?.(REDUCED_MOTION);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${STATE_LAYER_CLASS}`) : null;
      if (!target) return;
      const ok = shouldRipple({
        button: event.button,
        isPrimary: event.isPrimary,
        disabled: isDisabledTarget(target),
        reducedMotion: Boolean(media?.matches),
      });
      if (ok) startRipple(target, event.clientX, event.clientY);
    };
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.animationName !== 'md-ripple' || !(event.target instanceof HTMLElement)) return;
      event.target.removeAttribute('data-md-ripple');
    };
    document.addEventListener('pointerdown', onPointerDown, { passive: true });
    document.addEventListener('animationend', onAnimationEnd);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('animationend', onAnimationEnd);
    };
  }, []);
}

/** Mount once near the root: turns on the pointer ripple for every `.md-state` element. */
export function RippleRoot() {
  useRipple();
  return null;
}
