'use client';
import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

/** Material 3 tabs on Radix (roving tabindex + ←→ Home End for free).
 *  primary   = page sections: a 3px cobalt indicator under the label, cobalt active label
 *              (`underline` is the older name of the same variant and stays the default);
 *  secondary = sections inside a card or panel: a 2px indicator across the whole tab, ink label;
 *  pill      = view switch inside a toolbar.
 *  The indicator is one element per tab list that slides (transform + width) to the active tab;
 *  until it has measured, the active tab draws its own rule, so the first paint is never bare.
 *  Every trigger carries the state layer (hover 8%, focus 10%, pressed 10%). */
type V = 'primary' | 'secondary' | 'underline' | 'pill';
const Ctx = React.createContext<V>('underline');

export const Tabs = ({ variant = 'underline', ...p }: React.ComponentProps<typeof TabsPrimitive.Root> & { variant?: V }) => (
  <Ctx.Provider value={variant}><TabsPrimitive.Root {...p} /></Ctx.Provider>
);

const isLine = (v: V) => v !== 'pill';
/** Horizontal padding of a primary tab (px-2): the indicator spans the label only. */
const PRIMARY_PAD = 8;

/** Measures the active trigger inside the list and moves the indicator onto it. */
function useIndicator(list: React.RefObject<HTMLDivElement | null>, indicator: React.RefObject<HTMLSpanElement | null>, variant: V) {
  const [ready, setReady] = React.useState(false);
  React.useLayoutEffect(() => {
    const el = list.current;
    const bar = indicator.current;
    if (!el || !bar || !isLine(variant)) return;
    const place = () => {
      const active = el.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (!active) {
        bar.style.opacity = '0';
        return;
      }
      let left = active.offsetLeft;
      let width = active.offsetWidth;
      if (variant !== 'secondary') {
        const inner = Math.max(24, width - 2 * PRIMARY_PAD);
        left += (width - inner) / 2;
        width = inner;
      }
      bar.style.opacity = '1';
      bar.style.width = `${width}px`;
      bar.style.transform = `translateX(${left}px)`;
      setReady(true);
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-state'], childList: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    ro?.observe(el);
    el.querySelectorAll('[role="tab"]').forEach((t) => ro?.observe(t));
    return () => {
      mo.disconnect();
      ro?.disconnect();
    };
  }, [list, indicator, variant]);
  return ready;
}

export const TabsList = ({ className, children, ...p }: React.ComponentProps<typeof TabsPrimitive.List>) => {
  const v = React.useContext(Ctx);
  const listRef = React.useRef<HTMLDivElement>(null);
  const barRef = React.useRef<HTMLSpanElement>(null);
  const ready = useIndicator(listRef, barRef, v);
  return (
    <TabsPrimitive.List
      ref={listRef}
      data-md-indicator={isLine(v) && ready ? 'on' : undefined}
      className={cn(
        'group/tabs',
        isLine(v) ? 'relative flex overflow-x-auto border-b [scrollbar-width:none]' : 'inline-flex gap-0.5 rounded-sm border bg-muted p-0.5',
        isLine(v) && (v === 'secondary' ? 'gap-0' : 'gap-1'),
        className,
      )}
      {...p}
    >
      {children}
      {isLine(v) && (
        <span
          ref={barRef}
          aria-hidden
          className={cn(
            'pointer-events-none absolute bottom-0 left-0 w-0 opacity-0 transition-[transform,width] duration-moderate ease-md-standard',
            v === 'secondary' ? 'h-0.5 bg-foreground' : 'h-[3px] rounded-t-xs bg-brand',
          )}
        />
      )}
    </TabsPrimitive.List>
  );
};

export const TabsTrigger = ({ className, ...p }: React.ComponentProps<typeof TabsPrimitive.Trigger>) => {
  const v = React.useContext(Ctx);
  return <TabsPrimitive.Trigger className={cn(
    'md-state whitespace-nowrap font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background',
    v === 'pill'
      ? 'h-control-xs rounded-xs px-2.5 text-body-sm text-muted-foreground hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-brand-text data-[state=active]:shadow-soft-sm'
      : cn(
          // The rule on the trigger is only the first-paint fallback; the sliding indicator takes over.
          'h-control-lg rounded-t-xs border-b-2 border-transparent text-body-sm text-muted-foreground hover:text-foreground',
          'group-data-[md-indicator=on]/tabs:data-[state=active]:border-transparent',
          // The list scrolls sideways, which clips anything outside it: the focus ring sits inside.
          'focus-visible:ring-inset focus-visible:ring-offset-0',
          v === 'secondary'
            ? 'px-4 data-[state=active]:border-foreground data-[state=active]:text-foreground'
            : 'px-2 data-[state=active]:border-brand data-[state=active]:text-brand-text',
        ),
    className)} {...p} />;
};
export const TabsContent = TabsPrimitive.Content;
