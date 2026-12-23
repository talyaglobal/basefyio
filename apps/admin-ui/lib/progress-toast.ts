import { toast } from 'sonner';

/** Long jobs (> 3 s): determinate progress toast with unit counter + Cancel. Use for import / export / upload / backup.
 *  Render the bar with a custom sonner toast (toast.custom) using bg-primary on bg-muted, h-1.5, rounded-full.
 *  `cancel.label` is common.toast.cancel in the caller's translator. */
export function progressToast(id: string, title: string, pct: number, unit: string, cancel?: { label: string; onClick: () => void }) {
  return toast.loading(title, {
    id,
    description: `${pct}% · ${unit}`,
    action: cancel,
    duration: Infinity,
  });
}

/** Reversible destructive actions: act now, offer Undo for 6 s. `undo.label` is common.toast.undo. */
export function undoToast(title: string, undo: { label: string; onClick: () => void }, description?: string) {
  toast.success(title, { description, duration: 6000, action: undo });
}
