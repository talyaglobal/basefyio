'use client';
import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

/** Tabs with two variants. underline = page sections · pill = view switch inside a toolbar.
 *  Radix gives roving tabindex + ←→ Home End for free. */
type V = 'underline' | 'pill';
const Ctx = React.createContext<V>('underline');

export const Tabs = ({ variant = 'underline', ...p }: React.ComponentProps<typeof TabsPrimitive.Root> & { variant?: V }) => (
  <Ctx.Provider value={variant}><TabsPrimitive.Root {...p} /></Ctx.Provider>
);
export const TabsList = ({ className, ...p }: React.ComponentProps<typeof TabsPrimitive.List>) => {
  const v = React.useContext(Ctx);
  return <TabsPrimitive.List className={cn(v === 'underline' ? 'flex gap-5 overflow-x-auto border-b [scrollbar-width:none]' : 'inline-flex gap-0.5 rounded-sm border bg-muted p-0.5', className)} {...p} />;
};
export const TabsTrigger = ({ className, ...p }: React.ComponentProps<typeof TabsPrimitive.Trigger>) => {
  const v = React.useContext(Ctx);
  return <TabsPrimitive.Trigger className={cn(
    'whitespace-nowrap font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background',
    v === 'underline'
      ? '-mb-px h-control-lg border-b-2 border-transparent px-0.5 text-body-sm text-muted-foreground hover:border-border-strong hover:text-foreground data-[state=active]:border-brand data-[state=active]:text-brand-text'
      : 'h-control-xs rounded-xs px-2.5 text-body-sm text-muted-foreground hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-brand-text data-[state=active]:shadow-soft-sm',
    className)} {...p} />;
};
export const TabsContent = TabsPrimitive.Content;
