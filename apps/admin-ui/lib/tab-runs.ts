import { useMemo, useState } from 'react';

interface Run {
  runId: string;
  cancelling: boolean;
}

/**
 * The queries an editor has under way, one per tab. Each tab has its own entry, so a query that
 * ends in one tab says nothing about the one still running in another, and a tab never starts a
 * second run on top of its first.
 */
export class TabRuns {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly changed: () => void = () => {}) {}

  /** False when the tab is already running something: the caller must not send the query. */
  start(tabId: string, runId = ''): boolean {
    if (this.runs.has(tabId)) return false;
    this.runs.set(tabId, { runId, cancelling: false });
    this.changed();
    return true;
  }

  end(tabId: string): void {
    if (this.runs.delete(tabId)) this.changed();
  }

  isRunning(tabId: string | undefined): boolean {
    return !!tabId && this.runs.has(tabId);
  }

  isCancelling(tabId: string | undefined): boolean {
    return !!tabId && this.runs.get(tabId)?.cancelling === true;
  }

  /** The run to cancel, or null when there is none or its cancel is already under way. */
  beginCancel(tabId: string): string | null {
    const run = this.runs.get(tabId);
    if (!run || run.cancelling) return null;
    run.cancelling = true;
    this.changed();
    return run.runId;
  }

  /** The cancel could not be sent; the run goes on and can be cancelled again. */
  cancelFailed(tabId: string): void {
    const run = this.runs.get(tabId);
    if (!run) return;
    run.cancelling = false;
    this.changed();
  }
}

export function useTabRuns(): TabRuns {
  const [, redraw] = useState(0);
  return useMemo(() => new TabRuns(() => redraw((n) => n + 1)), []);
}
