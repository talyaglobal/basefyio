'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import { Activity, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { openEventStream } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  INSPECTOR_MAX_EVENTS,
  connectionAfterError,
  formatEventTime,
  initialInspectorState,
  inspectorReducer,
  parseInspectorFrame,
  payloadPreview,
  type InspectorAction,
  type InspectorConnection,
  type InspectorEvent,
  type InspectorState,
} from '@/lib/realtime-inspector';

interface RealtimeInspectorPanelProps {
  projectId: string;
}

const OPERATION_VARIANT: Record<string, 'success' | 'info' | 'danger' | 'neutral'> = {
  INSERT: 'success',
  UPDATE: 'info',
  DELETE: 'danger',
};

function reducer(state: InspectorState, action: InspectorAction) {
  return inspectorReducer(state, action);
}

function ConnectionBadge({ connection }: { connection: InspectorConnection }) {
  const t = useTranslations('realtime.inspector');
  switch (connection.state) {
    case 'live':
      return <Badge variant="success">{t('live')}</Badge>;
    case 'connecting':
      return <Badge variant="neutral">{t('connecting')}</Badge>;
    case 'reconnecting':
      return <Badge variant="warning">{t('reconnecting')}</Badge>;
    default:
      return <Badge variant="danger">{t('disconnected')}</Badge>;
  }
}

function EventRow({ event }: { event: InspectorEvent }) {
  const t = useTranslations('realtime.inspector');
  const name = event.target || t('unknown');
  const target = event.collection ? t('collectionTarget', { name }) : name;
  const label = event.kind === 'data_change' ? event.operation : `${event.kind} · ${event.operation}`;
  return (
    <details className="group px-4 py-2 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-3">
        <span className="w-24 shrink-0 font-mono text-xs text-muted-foreground" title={event.time}>
          {formatEventTime(event.time)}
        </span>
        <Badge variant={OPERATION_VARIANT[event.operation] ?? 'neutral'} icon={false}>
          {label}
        </Badge>
        <span className="w-36 shrink-0 truncate font-mono text-xs" title={target}>
          {target}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {payloadPreview(event.payload)}
        </span>
      </summary>
      <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
        {JSON.stringify(event.payload, null, 2) ?? 'undefined'}
      </pre>
    </details>
  );
}

/**
 * Live view of the project's realtime traffic: the change events of every
 * enabled table and collection, read as the service role through the
 * dashboard's inspect stream. Keeps the last INSPECTOR_MAX_EVENTS rows;
 * reconnects with backoff when the connection drops.
 */
export function RealtimeInspectorPanel({ projectId }: RealtimeInspectorPanelProps) {
  const [state, dispatch] = useReducer(reducer, initialInspectorState);
  const [connection, setConnection] = useState<InspectorConnection>({ state: 'connecting' });
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const t = useTranslations('realtime.inspector');

  useEffect(() => {
    setConnection({ state: 'connecting' });
    const handle = openEventStream(
      `/api/proxy/projects/${encodeURIComponent(projectId)}/realtime-bindings/inspect`,
      {
        reconnect: true,
        onOpen: () => setConnection({ state: 'live' }),
        onEvent: (type, data) => {
          if (type === 'reconnect') {
            // The server is restarting; the stream ends and is reopened.
            setConnection({ state: 'reconnecting', message: 'restarting' });
            return;
          }
          const event = parseInspectorFrame(type, data, ++seq.current);
          if (event) dispatch({ type: 'event', event });
        },
        onError: (err) => setConnection(connectionAfterError(err.status)),
      },
    );
    return () => handle.close();
  }, [projectId, attempt]);

  const message =
    connection.state === 'reconnecting' || connection.state === 'error'
      ? connection.message === 'refused'
        ? t('refused', { status: String(connection.status) })
        : t(connection.message)
      : null;

  return (
    <section className="space-y-3 rounded-md border bg-card p-6" aria-labelledby="realtime-inspector-title">
      <div className="flex flex-wrap items-center gap-2">
        <Activity className="h-5 w-5 text-primary" />
        <h2 id="realtime-inspector-title" className="text-title-sm">
          {t('title')}
        </h2>
        <ConnectionBadge connection={connection} />
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => dispatch({ type: state.paused ? 'resume' : 'pause' })}
          >
            {state.paused ? <Play /> : <Pause />}
            {state.paused ? t('resume') : t('pause')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => dispatch({ type: 'clear' })}
            disabled={state.events.length === 0 && state.pending.length === 0}
          >
            <Trash2 />
            {t('clear')}
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {t('intro', { max: String(INSPECTOR_MAX_EVENTS) })}
      </p>

      {message && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-text"
        >
          <span className="flex-1">{message}</span>
          {connection.state === 'error' && (
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              <RotateCcw />
              {t('retry')}
            </Button>
          )}
        </div>
      )}

      {state.paused && (
        <p className="text-xs text-muted-foreground" data-testid="realtime-inspector-pending">
          {t(state.pending.length >= INSPECTOR_MAX_EVENTS ? 'pausedFull' : 'paused', {
            count: state.pending.length,
            shown: String(state.pending.length),
          })}
        </p>
      )}

      {state.events.length === 0 ? (
        <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {connection.state === 'live'
            ? t('waiting')
            : t('none')}
        </p>
      ) : (
        <div className="max-h-[28rem] divide-y overflow-y-auto rounded-md border" aria-live="off">
          {state.events.map((event) => (
            <EventRow key={event.key} event={event} />
          ))}
        </div>
      )}
    </section>
  );
}
