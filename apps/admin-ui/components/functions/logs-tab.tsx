'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { mergeLogLines, nextSince, type FunctionLogLine } from '@/lib/functions';
import { LogLines } from './log-lines';

const POLL_MS = 2000;

/** Live tail: polls /logs with `since` every 2 s while the tab is visible. */
export function LogsTab({ projectId, slug }: { projectId: string; slug: string }) {
  const [lines, setLines] = useState<FunctionLogLine[]>([]);
  const [dropped, setDropped] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const sinceRef = useRef<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    let inFlight = false;

    async function poll() {
      if (inFlight || cancelled || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const page = await api.functions.logs(projectId, slug, { since: sinceRef.current });
        if (cancelled) return;
        setError(null);
        if (page.dropped > 0) setDropped((d) => d + page.dropped);
        if (page.items.length > 0) {
          sinceRef.current = nextSince(page.items, sinceRef.current);
          setLines((prev) => mergeLogLines(prev, page.items));
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Could not read logs.');
      } finally {
        inFlight = false;
      }
    }

    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [projectId, slug, paused]);

  useEffect(() => {
    const el = boxRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onScroll = () => {
      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setLines([]);
            setDropped(0);
          }}
        >
          Clear
        </Button>
        <span className="text-sm text-muted-foreground" role="status">
          {paused ? 'Paused' : 'Live: checks every 2 seconds while this page is visible'}
        </span>
      </div>
      {error && (
        <Alert variant="warning" title="Could not read logs.">
          {error} Trying again.
        </Alert>
      )}
      {dropped > 0 && (
        <Alert variant="warning" title={`${dropped.toLocaleString('en-US')} log line${dropped === 1 ? ' was' : 's were'} dropped.`}>
          The function wrote faster than the log limit allows.
        </Alert>
      )}
      <LogLines lines={lines} empty="No logs yet. Call the function and they appear here." label="Function logs" innerRef={boxRef} className="h-[28rem]" />
    </div>
  );
}
