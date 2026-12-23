import { toast } from 'sonner';

/**
 * Copy text and report what really happened: the clipboard can be missing (plain http), denied by the browser, or
 * refused because the page lost focus. With `done` the success is announced too; without it the caller shows its own mark.
 */
export async function copyText(text: string, done?: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.');
    return false;
  }
  if (done) toast.success(done);
  return true;
}
