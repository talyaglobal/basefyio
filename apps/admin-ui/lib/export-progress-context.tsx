'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { getAccessToken, hasSession } from '@/lib/auth';
import { isPublicAuthPath, trackJob } from '@/lib/job-tracker';
import { forgetExport, readSavedExports, saveExport, type SavedExport } from '@/lib/saved-exports';
import type { ExportJobProgressEvent, ExportJobResult, TextCode } from '@/lib/types';

export interface ActiveExport {
  jobId: string;
  projectId: string;
  projectName: string;
  startedAt: number;
  status: 'running' | 'completed' | 'failed';
  state: string;
  progress?: ExportJobProgressEvent;
  result?: ExportJobResult;
  error?: string;
  errorCode?: TextCode;
}

interface ExportProgressContextValue {
  activeExports: ActiveExport[];
  startTracking: (
    jobId: string,
    projectId: string,
    projectName: string,
    onComplete?: () => void,
  ) => void;
  dismiss: (jobId?: string) => void;
  modalShowingExport: boolean;
  setModalShowingExport: (v: boolean) => void;
  onReopenModal: (() => void) | null;
  setOnReopenModal: (fn: (() => void) | null) => void;
}

const ExportProgressContext = createContext<ExportProgressContextValue>({
  activeExports: [],
  startTracking: () => {},
  dismiss: () => {},
  modalShowingExport: false,
  setModalShowingExport: () => {},
  onReopenModal: null,
  setOnReopenModal: () => {},
});

export function useExportProgress() {
  return useContext(ExportProgressContext);
}

export function ExportProgressProvider({ children }: { children: ReactNode }) {
  const [activeExports, setActiveExports] = useState<ActiveExport[]>([]);
  const [modalShowingExport, setModalShowingExport] = useState(false);
  const [onReopenModal, setOnReopenModalState] = useState<(() => void) | null>(null);
  const trackersRef = useRef<Record<string, { stop(): void }>>({});
  const resumedRef = useRef(false);
  // Read through a ref: a change of language must not give startTracking a new identity.
  const t = useTranslations('common.exportToast');
  const text = useRef(t);
  text.current = t;

  const setOnReopenModal = useCallback((fn: (() => void) | null) => {
    setOnReopenModalState(() => fn);
  }, []);

  const setExport = useCallback((jobId: string, patch: Partial<ActiveExport>) => {
    setActiveExports((prev) => {
      const idx = prev.findIndex((x) => x.jobId === jobId);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = { ...next[idx], ...patch };
      return next;
    });
  }, []);

  const stopTracking = useCallback((jobId: string) => {
    trackersRef.current[jobId]?.stop();
    delete trackersRef.current[jobId];
  }, []);

  const follow = useCallback((job: SavedExport, resumed: boolean, onComplete?: () => void) => {
    const { jobId, projectId } = job;
    stopTracking(jobId);
    saveExport(job);
    setActiveExports((prev) =>
      prev.some((x) => x.jobId === jobId)
        ? prev
        : [{ ...job, status: 'running' as const, state: 'waiting' }, ...prev],
    );

    const ended = (patch: Partial<ActiveExport>) => {
      delete trackersRef.current[jobId];
      forgetExport(jobId);
      setExport(jobId, patch);
    };

    trackersRef.current[jobId] = trackJob({
      openStream: (callbacks) => api.projects.streamExportProgress(projectId, jobId, callbacks),
      readStatus: () => api.projects.getExportStatus(projectId, jobId),
      pollMs: 2000,
      mayPoll: hasSession,
      failedFallback: 'Export failed',
      onState: (state) => setExport(jobId, { state }),
      onProgress: (progress) => setExport(jobId, { progress: progress as ExportJobProgressEvent }),
      onCompleted: (result) => {
        ended({
          state: 'completed',
          status: 'completed',
          progress: { step: 'completed', detail: 'Export completed', detailCode: { code: 'EXPORT_DONE' }, percent: 100 },
          result: (result as ExportJobResult | undefined) ?? undefined,
          error: undefined,
        });
        onComplete?.();
      },
      onFailed: (error, errorCode) => ended({ state: 'failed', status: 'failed', error, errorCode }),
      onGone: () => {
        ended({ state: 'failed', status: 'failed', error: text.current('gone') });
        // One picked up again after a reload simply ended meanwhile: nothing to report.
        if (resumed) setActiveExports((prev) => prev.filter((x) => x.jobId !== jobId));
      },
    });
  }, [setExport, stopTracking]);

  const startTracking = useCallback((
    jobId: string,
    projectId: string,
    projectName: string,
    onComplete?: () => void,
  ) => {
    follow({ jobId, projectId, projectName, startedAt: Date.now() }, false, onComplete);
  }, [follow]);

  const dismiss = useCallback((jobId?: string) => {
    if (jobId) {
      stopTracking(jobId);
      forgetExport(jobId);
    }
    setActiveExports((prev) => prev.filter((x) => (jobId ? x.jobId !== jobId : x.status === 'running')));
  }, [stopTracking]);

  const pathname = usePathname();

  useEffect(() => {
    // As for imports (#276): only for a signed-in user, away from the sign-in pages.
    if (resumedRef.current || isPublicAuthPath(pathname) || !getAccessToken()) return;
    resumedRef.current = true;
    // Newest first in storage, and each one goes to the top of the list.
    readSavedExports().reverse().forEach((x) => {
      if (!trackersRef.current[x.jobId]) follow(x, true);
    });
  }, [follow, pathname]);

  useEffect(() => {
    const trackers = trackersRef.current;
    return () => {
      Object.keys(trackers).forEach((jobId) => {
        trackers[jobId].stop();
        delete trackers[jobId];
      });
      resumedRef.current = false;
    };
  }, []);

  return (
    <ExportProgressContext.Provider
      value={{
        activeExports,
        startTracking,
        dismiss,
        modalShowingExport,
        setModalShowingExport,
        onReopenModal,
        setOnReopenModal,
      }}
    >
      {children}
    </ExportProgressContext.Provider>
  );
}

