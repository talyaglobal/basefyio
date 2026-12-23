'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The dimmed layer behind a side panel that floats over the page as a drawer (below 1024 px). Clicking it closes the
 * panel. It is for pointer users only; the panel has its own close button for the keyboard, so it stays out of the tab order.
 */
export function SidePanelBackdrop({ onClose, className }: { onClose: () => void; className?: string }) {
  const t = useTranslations('shell.sidePanel');
  return (
    <Button
      type="button"
      variant="ghost"
      tabIndex={-1}
      aria-label={t('close')}
      onClick={onClose}
      className={cn('fixed inset-x-0 bottom-0 top-[var(--header-h,3.5rem)] h-auto cursor-default rounded-none bg-foreground/30 hover:bg-foreground/30 lg:hidden', className)}
    />
  );
}
