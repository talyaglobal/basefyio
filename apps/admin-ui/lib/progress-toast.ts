import { toast } from 'sonner';

/** Long jobs (> 3 s): determinate progress toast with unit counter + Cancel. Use for import / export / upload / backup.
 *  Render the bar with a custom sonner toast (toast.custom) using bg-primary on bg-muted, h-1.5, rounded-full. */
export function progressToast(id: string, title: string, pct: number, unit: string, onCancel?: () => void) {
  return toast.loading(title, {
    id,
    description: `${pct}% · ${unit}`,
    action: onCancel ? { label: 'Cancel', onClick: onCancel } : undefined,
    duration: Infinity,
  });
}

/** Reversible destructive actions: act now, offer Undo for 6 s. */
export function undoToast(title: string, undo: () => void, description?: string) {
  toast.success(title, { description, duration: 6000, action: { label: 'Undo', onClick: undo } });
}
