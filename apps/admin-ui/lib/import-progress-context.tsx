'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getAccessToken, hasSession } from '@/lib/auth';
import { createContext, useContext, useState, useRef, useCallback, useEffect, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { isPublicAuthPath, trackJob } from '@/lib/job-tracker';
import {
  normalizeImportProgressData,
  type ImportProgressData,
  type ImportJobProgressEvent,
  type TextCode,
} from '@/lib/types';
import { saveProjectSupabaseImportLog } from './import-log-storage';
import { toast } from 'sonner';

import { ACTIVE_IMPORT_KEY as STORAGE_KEY } from '@/lib/saved-exports';

export interface ActiveImport {
  jobId: string;
  projectName: string;
  /** Target project id (Supabase import enqueues a project before the job runs). */
  projectId?: string;
  /** Wall-clock start for ETA (persists across minimize / page refresh when possible). */
  startedAt: number;
  step: string;
  detail: string;
  detailCode?: TextCode;
  percent: number;
  status: 'running' | 'completed' | 'failed';
  result?: ImportProgressData;
  error?: string;
  errorCode?: TextCode;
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

export function ImportProgressProvider({ children }: { children: ReactNode }) {
  const [activeImport, setActiveImport] = useState<ActiveImport | null>(null);
  const [modalShowingImport, setModalShowingImport] = useState(false);
  const trackerRef = useRef<{ stop(): void } | null>(null);
  const [onReopenModal, setOnReopenModalState] = useState<(() => void) | null>(null);
  const resumedRef = useRef(false);
  const lastAutoCancelToastJobRef = useRef<string | null>(null);
  // Read through a ref: a change of language must not give startTracking a new identity.
  const t = useTranslations('common.importToast');
  const text = useRef(t);
  text.current = t;

  const isAutoCancelledFailure = useCallback((error: string) => {
    const value = (error || '').toLowerCase();
    return (
      value.includes('auto-cancelled') ||
      value.includes('stale import job') ||
      value.includes('health monitor') ||
      value.includes('recovered after server restart')
    );
  }, []);

  const stopTracker = useCallback(() => {
    trackerRef.current?.stop();
    trackerRef.current = null;
  }, []);

  const dismiss = useCallback(() => {
    setActiveImport(null);
    clearPersistedJob();
    stopTracker();
  }, [stopTracker]);

  const cancelImport = useCallback(async () => {
    const current = activeImportRef.current;
    if (!current || current.status !== 'running') return;

    try {
      await api.projects.cancelImport(current.jobId);
    } catch {}

    stopTracker();
    setActiveImport(null);
    clearPersistedJob();
    setModalShowingImport(false);
  }, [stopTracker]);

  const activeImportRef = useRef(activeImport);
  activeImportRef.current = activeImport;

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
      resumed = false,
    ) => {
    stopTracker();

    const t0 = startedAt ?? Date.now();
    persistJob(jobId, projectName, t0, projectId);

    setActiveImport({
      jobId,
      projectName,
      ...(projectId ? { projectId } : {}),
      startedAt: t0,
      step: 'connect',
      detail: 'Connecting to Supabase...',
      detailCode: { code: 'PROGRESS_CONNECTING_SUPABASE' },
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
            detailCode: { code: 'PROGRESS_IMPORT_DONE' },
            percent: 100,
            status: 'completed',
            result: progress,
          };
        });
        clearPersistedJob();
        onComplete?.();
      } catch (err) {
        console.error('[import-progress] Error in onCompleted handler:', err);
      }
    };

    const handleFailed = (error: string, errorCode?: TextCode) => {
      setActiveImport((prev) => {
        if (!prev || prev.jobId !== jobId) return prev;
        return {
          ...prev,
          step: 'failed',
          detail: error,
          detailCode: errorCode,
          percent: prev.percent,
          status: 'failed',
          error,
          errorCode,
        };
      });
      clearPersistedJob();
      if (isAutoCancelledFailure(error) && lastAutoCancelToastJobRef.current !== jobId) {
        lastAutoCancelToastJobRef.current = jobId;
        toast.warning(text.current('autoCancelled'), {
          description: text.current('autoCancelledDescription'),
        });
      }
    };

    trackerRef.current = trackJob({
      openStream: (callbacks) => api.projects.streamImportProgress(jobId, callbacks),
      readStatus: () => api.projects.getImportJobStatus(jobId),
      pollMs: 3000,
      mayPoll: hasSession,
      failedFallback: 'Import failed',
      onProgress: (raw) => {
        const data = raw as Partial<ImportJobProgressEvent>;
        if (!data.step) return;
        const { step, detail = '', detailCode, strategy } = data;
        setActiveImport((prev) => {
          if (!prev || prev.jobId !== jobId) return prev;
          return {
            ...prev,
            step,
            detail,
            detailCode,
            // The poll can answer with a slightly older reading than the stream.
            percent: Math.max(data.percent || 0, prev.percent),
            ...(strategy ? { strategy } : {}),
          };
        });
      },
      onCompleted: (result, progress) => handleCompleted(result ?? progress),
      onFailed: handleFailed,
      onGone: () => {
        // One picked up again after a reload simply ended meanwhile: nothing to report.
        if (resumed) dismiss();
        else handleFailed(text.current('gone'));
      },
    });
  }, [dismiss, isAutoCancelledFailure, stopTracker]);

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
      true,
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
