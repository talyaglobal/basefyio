import { createElement } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

/** The refusal as a component: the toaster stands inside the provider, so no caller passes a translator. */
function CopyFailed() {
  return useTranslations('common.copy')('failedByHand');
}

/**
 * Copy text and report what really happened: the clipboard can be missing (plain http), denied by the browser, or
 * refused because the page lost focus. With `done` the success is announced too; without it the caller shows its own mark.
 */
export async function copyText(text: string, done?: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // A function, not the element itself: sonner draws a bare element without the icon.
    toast.error(() => createElement(CopyFailed));
    return false;
  }
  if (done) toast.success(done);
  return true;
}
