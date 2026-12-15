'use client';
import { CircleDot } from 'lucide-react';
import { Button } from './button';

/** SaveBar — renders ONLY when dirty. Sticky bottom, glass (it is an overlay). */
export function SaveBar({ count, saving, invalid, onSave, onDiscard }: { count: number; saving?: boolean; invalid?: boolean; onSave: () => void; onDiscard: () => void }) {
  if (count === 0) return null;
  return (
    <div role="region" aria-label="Unsaved changes" className="sticky bottom-4 z-10 flex items-center gap-3 rounded-md border bg-popover py-2 pl-4 pr-2 shadow-float">
      <CircleDot className="size-4 text-info-text" aria-hidden />
      <span aria-live="polite" className="flex-1 font-medium">{count} unsaved {count === 1 ? 'change' : 'changes'}</span>
      <Button variant="ghost" onClick={onDiscard}>Discard</Button>
      <Button onClick={onSave} loading={saving} disabled={invalid} className="min-w-[132px]">{saving ? 'Saving' : 'Save changes'}</Button>
    </div>
  );
}
