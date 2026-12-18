/** Size arithmetic for the migration screen's splitters. */

export function clampPaneSize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * The size after a key press on a splitter, or null when the key does not move
 * it: the two arrow keys step, Home resets, End goes to the maximum.
 */
export function nudgePaneSize(
  key: string,
  current: number,
  opts: { step: number; min: number; max: number; reset: number; decrease: string; increase: string },
): number | null {
  if (key === opts.decrease) return clampPaneSize(current - opts.step, opts.min, opts.max);
  if (key === opts.increase) return clampPaneSize(current + opts.step, opts.min, opts.max);
  if (key === 'Home') return clampPaneSize(opts.reset, opts.min, opts.max);
  if (key === 'End') return clampPaneSize(opts.max, opts.min, opts.max);
  return null;
}
