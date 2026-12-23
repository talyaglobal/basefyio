'use client';

import { usePathname } from 'next/navigation';
import { getAccessToken } from '@/lib/auth';
import { createContext, useContext, useState, useRef, useCallback, useEffect, type ReactNode } from 'react';
import { api, type EventStreamHandle } from '@/lib/api';
import {
  normalizeImportProgressData,
  type ImportProgressData,
  type ImportJobProgressEvent,
} from '@/lib/types';
import { saveProjectSupabaseImportLog } from './import-log-storage';
import { toast } from 'sonner';

const STORAGE_KEY = 'basefyio_active_import';

export interface ActiveImport {
  jobId: string;
  projectName: string;
  /** Target project id (Supabase import enqueues a project before the job runs). */
  projectId?: string;
  /** Wall-clock start for ETA (persists across minimize / page refresh when possible). */
  startedAt: number;
  step: string;
  detail: string;
  percent: number;
  status: 'running' | 'completed' | 'failed';
  result?: ImportProgressData;
  error?: string;
  /** Active fetch strategy label (e.g. "PostgREST", "Direct SQL") */
  strategy?: string;
}

interface ImportProgressContextValue {
  activeImport: ActiveImport | null;
  startTracking: (
    jobId: string,
    projectName: string,
    onComplete?: () => void,
    startedAt?: number,
    projectId?: string,
  ) => void;
  cancelImport: () => Promise<void>;
  dismiss: () => void;
  modalShowingImport: boolean;
  setModalShowingImport: (v: boolean) => void;
  onReopenModal: (() => void) | null;
  setOnReopenModal: (fn: (() => void) | null) => void;
}

const ImportProgressContext = createContext<ImportProgressContextValue>({
  activeImport: null,
  startTracking: () => {},
  cancelImport: async () => {},
  dismiss: () => {},
  modalShowingImport: false,
  setModalShowingImport: () => {},
  onReopenModal: null,
  setOnReopenModal: () => {},
});

export function useImportProgress() {
  return useContext(ImportProgressContext);
}

function persistJob(
  jobId: string,
  projectName: string,
  startedAt: number,
  projectId?: string,
) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ jobId, projectName, startedAt, projectId }),
    );
  } catch {}
}

function clearPersistedJob() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

function getPersistedJob(): {
  jobId: string;
  projectName: string;
  startedAt: number;
  projectId?: string;
} | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
      if (parsed?.jobId && parsed?.projectName) {
      return {
        jobId: parsed.jobId,
        projectName: parsed.projectName,
        startedAt:
          typeof parsed.startedAt === 'number' ? parsed.startedAt : Date.now(),
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId : undefined,
      };
    }
  } catch {}
  return null;
}

const STALE_JOB_MS = 12 * 60 * 60 * 1000;
const PUBLIC_AUTH_PATHS = ['/login', '/signup', '/forgot-password', '/reset-password', '/set-new-password', '/auth', '/cli-authorize', '/mobile-authorize', '/mobile-callback'];

function isPublicAuthPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return PUBLIC_AUTH_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

export function ImportProgressProvider({ children }: { children: ReactNode }) {
  const [activeImport, setActiveImport] = useState<ActiveImport | null>(null);
  const [modalShowingImport, setModalShowingImport] = useState(false);
  const esRef = useRef<EventStreamHandle | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onCompletedRef = useRef<((data: ImportProgressData) => void) | null>(null);
  const [onReopenModal, setOnReopenModalState] = useState<(() => void) | null>(null);
  const resumedRef = useRef(false);
  const lastAutoCancelToastJobRef = useRef<string | null>(null);

  const isAutoCancelledFailure = useCallback((error: string) => {
    const value = (error || '').toLowerCase();
    return (
      value.includes('auto-cancelled') ||
      value.includes('stale import job') ||
      value.includes('health monitor') ||
      value.includes('recovered after server restart')
    );
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    setActiveImport(null);
    clearPersistedJob();
    stopPolling();
  }, [stopPolling]);

  const cancelImport = useCallback(async () => {
    const current = activeImportRef.current;
    if (!current || current.status !== 'running') return;

    try {
      await api.projects.cancelImport(current.jobId);
    } catch {}

    esRef.current?.close();
    esRef.current = null;
    stopPolling();
    setActiveImport(null);
    clearPersistedJob();
    setModalShowingImport(false);
  }, [stopPolling]);

  const activeImportRef = useRef(activeImport);
  activeImportRef.current = activeImport;

  const onCompleteCallbackRef = useRef<(() => void) | null>(null);

  const setOnReopenModal = useCallback((fn: (() => void) | null) => {
    setOnReopenModalState(() => fn);
  }, []);

  const startTracking = useCallback(
    (
      jobId: string,
      projectName: string,
      onComplete?: () => void,
      startedAt?: number,
      projectId?: string,
    ) => {
    esRef.current?.close();
    stopPolling();
    onCompleteCallbackRef.current = onComplete || null;

    const t0 = startedAt ?? Date.now();
    persistJob(jobId, projectName, t0, projectId);

    setActiveImport({
      jobId,
      projectName,
      ...(projectId ? { projectId } : {}),
      startedAt: t0,
      step: 'connect',
      detail: 'Connecting to Supabase...',
      percent: 0,
      status: 'running',
    });

    const handleCompleted = (data: any) => {
      try {
        const rawProgress = data?.progress ?? data?.result ?? data;
        const progress = normalizeImportProgressData(rawProgress);
        if (projectId) {
          try {
            saveProjectSupabaseImportLog(projectId, progress);
          } catch (saveErr) {
            console.warn('[import-progress] Failed to save import log to localStorage:', saveErr);
          }
        }
        setActiveImport((prev) => {
          if (!prev || prev.jobId !== jobId) return prev;
          return {
            ...prev,
            ...(projectId ? { projectId } : {}),
            step: 'completed',
            detail: 'Import complete',
            percent: 100,
            status: 'completed',
            result: progress,
          };
        });
        clearPersistedJob();
        stopPolling();
        onCompletedRef.current?.(progress);
        onCompleteCallbackRef.current?.();
      } catch (err) {
        console.error('[import-progress] Error in onCompleted handler:', err);
      }
    };

    const handleFailed = (error: string) => {
      setActiveImport((prev) => {
        if (!prev || prev.jobId !== jobId) return prev;
        return {
          ...prev,
          step: 'failed',
          detail: error,
          percent: prev.percent,
          status: 'failed',
          error,
        };
      });
      clearPersistedJob();
      stopPolling();
      if (isAutoCancelledFailure(error) && lastAutoCancelToastJobRef.current !== jobId) {
        lastAutoCancelToastJobRef.current = jobId;
        toast.warning('Previous stuck import was auto-cancelled', {
          description: 'Your import worker recovered old queue items. Please retry this import.',
        });
      }
    };

    const es = api.projects.streamImportProgress(jobId, {
      onProgress: (data: ImportJobProgressEvent) => {
        setActiveImport((prev) => {
          if (!prev || prev.jobId !== jobId) return prev;
          return {
            ...prev,
            step: data.step,
            detail: data.detail,
            percent: data.percent || prev.percent,
            ...(data.strategy ? { strategy: data.strategy } : {}),
          };
        });
      },
      onCompleted: (data: any) => {
        handleCompleted(data);
        es.close();
      },
      onFailed: (error: string) => {
        handleFailed(error);
        es.close();
      },
    });

    esRef.current = es;

    pollRef.current = setInterval(async () => {
      const current = activeImportRef.current;
      if (!current || current.status !== 'running' || current.jobId !== jobId) {
        stopPolling();
        return;
      }
      try {
        const status = await api.projects.getImportJobStatus(jobId);
        if (!status) return;

        if (status.state === 'completed') {
          const resultData = status.result ?? status.progress;
          handleCompleted(resultData);
          esRef.current?.close();
          return;
        }

        if (status.state === 'failed') {
          handleFailed(status.failedReason || 'Import failed');
          esRef.current?.close();
          return;
        }

        if (status.progress && typeof status.progress === 'object') {
          const p = status.progress as any;
          if (p.step && p.detail) {
            setActiveImport((prev) => {
              if (!prev || prev.jobId !== jobId || prev.status !== 'running') return prev;
              const newPercent = p.percent ?? prev.percent;
              if (newPercent <= prev.percent && p.detail === prev.detail) return prev;
              return {
                ...prev,
                step: p.step,
                detail: p.detail,
                percent: newPercent,
                ...(p.strategy ? { strategy: p.strategy } : {}),
              };
            });
          }
        }
      } catch {
        // Polling error — SSE may still be working, ignore
      }
    }, 3000);
  }, [isAutoCancelledFailure, stopPolling]);

  const pathname = usePathname();

  useEffect(() => {
    if (resumedRef.current) return;
    // A saved import is picked up again only for a signed-in user, away from the sign-in and
    // password pages (#276): there the progress calls are refused and the corner widget
    // flickered over the login form. Evaluated again on every page change, so it resumes
    // right after sign-in.
    if (isPublicAuthPath(pathname) || !getAccessToken()) return;

    const saved = getPersistedJob();
    if (!saved) {
      resumedRef.current = true;
      return;
    }
    resumedRef.current = true;
    // A job older than this is long over; showing it again only confuses.
    if (Date.now() - saved.startedAt > STALE_JOB_MS) {
      clearPersistedJob();
      return;
    }

    startTracking(
      saved.jobId,
      saved.projectName,
      undefined,
      saved.startedAt,
      saved.projectId,
    );
  }, [startTracking, pathname]);

  return (
    <ImportProgressContext.Provider value={{
      activeImport, startTracking, cancelImport, dismiss, modalShowingImport, setModalShowingImport,
      onReopenModal, setOnReopenModal,
    }}>
      {children}
    </ImportProgressContext.Provider>
  );
}
