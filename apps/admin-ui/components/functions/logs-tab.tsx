'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import {
  LOG_LEVELS,
  LOG_SEARCH_MAX,
  levelFilterParam,
  logsSinceHour,
  mergeLogLines,
  nextAfterCursor,
  normalizeLogSearch,
  type FunctionLogLine,
  type LogLevel,
} from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';
import { LogLines } from './log-lines';

const POLL_MS = 2000;
const SEARCH_DEBOUNCE_MS = 400;

/**
 * Logs with a level filter and a text search. The first load of a filter set reads the last hour;
 * after that the tab follows the log by line id every 2 s while it is visible and live.
 */
export function LogsTab({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useTranslations('functions.logs');
  const tErrors = useTranslations('errors');
  const [lines, setLines] = useState<FunctionLogLine[]>([]);
  const [dropped, setDropped] = useState(0);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [paused, setPaused] = useState(false);
  const [levels, setLevels] = useState<LogLevel[]>(LOG_LEVELS);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const afterRef = useRef<string | null>(null);
  const sinceRef = useRef<string>(logsSinceHour());
  const keyRef = useRef<string>('');
  const boxRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const timer = setTimeout(() => setQ(normalizeLogSearch(search)), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const levelParam = levelFilterParam(levels);
  const filterKey = `${projectId}|${slug}|${levelParam ?? ''}|${q}`;
  const filtered = levelParam !== null || q !== '';

  useEffect(() => {
    // A new filter set starts over: clear the lines and read the last hour again (also while paused).
    if (keyRef.current !== filterKey) {
      keyRef.current = filterKey;
      afterRef.current = null;
      sinceRef.current = logsSinceHour();
      setLines([]);
      setDropped(0);
      setError(null);
    }
    if (paused) return;
    let cancelled = false;
    let inFlight = false;

    async function poll() {
      if (inFlight || cancelled || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const page = await api.functions.logs(projectId, slug, {
          ...(afterRef.current ? { after: afterRef.current } : { since: sinceRef.current }),
          level: levels,
          q,
        });
        if (cancelled) return;
        setError(null);
        if (page.dropped > 0) setDropped((d) => d + page.dropped);
        afterRef.current = nextAfterCursor(page, afterRef.current);
        if (page.items.length > 0) setLines((prev) => mergeLogLines(prev, page.items));
      } catch (e) {
        if (!cancelled) setError({ cause: e });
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
    // `levels` and `q` are part of filterKey; the effect restarts on filter, project, function and pause changes only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, paused]);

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

  function toggleLevel(level: LogLevel) {
    setLevels((prev) => {
      // At least one level stays on: an empty set would show nothing.
      if (prev.includes(level)) return prev.length > 1 ? prev.filter((l) => l !== level) : prev;
      return LOG_LEVELS.filter((l) => l === level || prev.includes(l));
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
          {paused ? t('resume') : t('pause')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setLines([]);
            setDropped(0);
          }}
        >
          {t('clear')}
        </Button>
        <span className="text-sm text-muted-foreground" role="status">
          {paused ? t('paused') : t('live')}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t('levels')} className="flex flex-wrap gap-2">
          {LOG_LEVELS.map((l) => (
            <Chip key={l} variant="filter" selected={levels.includes(l)} onClick={() => toggleLevel(l)}>
              {l}
            </Chip>
          ))}
        </div>
        <div className="min-w-56 flex-1 sm:max-w-sm">
          <label htmlFor="logs-search" className="sr-only">{t('searchLabel')}</label>
          <Input
            id="logs-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            maxLength={LOG_SEARCH_MAX}
            placeholder={t('searchPlaceholder')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      </div>
      {error && (
        <Alert variant="warning" title={t('readFailed')}>
          {t('tryingAgain', { error: errorText(error.cause, tErrors, { fallback: t('readFailed') }) })}
        </Alert>
      )}
      {dropped > 0 && (
        <Alert variant="warning" title={t('dropped', { count: dropped })}>
          {t('droppedDescription')}
        </Alert>
      )}
      <LogLines
        lines={lines}
        empty={filtered ? t('noMatch') : t('empty')}
        label={t('label')}
        innerRef={boxRef}
        className="h-[28rem]"
      />
    </div>
  );
}
