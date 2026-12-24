'use client';

/**
 * #161: the rebuilt AI assistant panel, shown only while the `ai_panel_v2`
 * feature flag is on for the signed-in person (see dashboard-shell.tsx).
 * `ai-assistant.tsx` stays the shipped panel until this one is proven.
 */

import { copyText } from '@/lib/copy-text';
import { answerWasLost, isTransientReadError } from '@/lib/transient-read';
import { AI_CLOSED_STRIP_PX, AI_PANEL_OPEN_CLASSES, isAiPanelDocked, publishAiDockWidth, setAiPanelOpenSignal } from '@/lib/ai-dock';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api, type AiSqlValidation } from '@/lib/api';
import {
  BASEFYIO_AI_SEND_EVENT,
  buildSqlRunErrorPrompt,
  buildSqlValidationFixPrompt,
  dispatchbasefyioAiMessage,
  type BasefyioAiSendDetail,
} from '@/lib/basefyio-ai-events';
import { dispatchbasefyioNotification } from '@/lib/notifications-context';
import { useActiveTeam } from '@/lib/dashboard-context';
import { answerProject, mentionedProject, otherProjectNotice, savedProject, type AnswerProject } from '@/lib/ai-project';
import { cn } from '@/lib/utils';
import { aiErrorText, availabilityAfterError } from '@/lib/ai-availability';
import { AiUnavailableNotice, AiUpgradeCard, useAiAvailability } from '@/components/ai-availability-notice';
import { RailLabel } from '@/components/rail-label';
import { SidePanelBackdrop } from '@/components/side-panel-backdrop';
import { GuideRailButton, GuideHeaderButton } from '@/components/page-guide-panel';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { closeGuidePanel, GUIDE_OPENED_EVENT, guidePanelOpenNow, PANEL_WIDTH_EVENT } from '@/lib/guide-panel';
import { Button } from '@/components/ui/button';
import { MarkdownView, MarkdownTable } from '@/components/ai-markdown';
import { parseMarkdown, resultTableMarkdown, type Block } from '@/lib/ai-markdown';
import { canHandOffPlan, planSqlStatements, prepareHandoff } from '@/lib/ai-plan-handoff';
import {
  grantsPublicWrite,
  isReadStatement,
  outcomeSentence,
  outcomeText,
  runPanelSql,
  stepCounts,
  type AgentStepStatus,
} from '@/lib/agent-sql';
import {
  ArrowDown,
  Bot,
  CheckCircle2,
  ChevronDown,
  PanelRightClose,
  Trash2,
  ChevronUp,
  Copy,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  MessageCircle,
  ClipboardList,
  Zap,
  XCircle,
} from 'lucide-react';
import { readPreference, savePreference } from '@/lib/preferences';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';


// ── Types ──────────────────────────────────────────────────────────────────────
type AiMode = 'ask' | 'plan' | 'agent';

interface AgentStep {
  sql: string;
  rows: number;
  preview?: string;
  error?: string;
  /** Absent on steps saved before approvals existed (they ran, or failed when `error` is set). */
  status?: AgentStepStatus;
  /** True when the statement changes data or schema (it ran, or will run, only after approval). */
  write?: boolean;
  /** A policy that lets anyone write. */
  publicWrite?: boolean;
  /**
   * Restored from saved history while it was waiting for approval. Whether it
   * ran later was not saved, so it is never offered to run again from here.
   */
  restored?: boolean;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  mode?: AiMode;
  agentSteps?: AgentStep[];
  /** Agent mode: the request and the model's plan, kept so an approval can finish the answer. */
  agentRequest?: string;
  agentPlan?: string;
  /** The project the answer was written for; its SQL runs on no other. */
  project?: AnswerProject;
  /** The reply is still streaming in; it is not saved to the server until it settles. */
  streaming?: boolean;
}

interface ChatSession {
  /** Stable local key (tabs, selection); equals `serverId` for a conversation loaded from the server. */
  id: string;
  /**
   * The server row. Null until it is created; turns are only ever filed under
   * this id, never under the local key (that was the "Chat session not found" 404).
   */
  serverId: string | null;
  messages: Message[];
}

interface AiContext {
  projectId?: string;
  projectName?: string;
  tables?: string[];
  page?: string;
  allProjects?: { id: string; name: string }[];
  mode?: AiMode;
}

// ── Helpers ────────────────────────────────────────────────────────────────────
/** The person pressed Stop; not an error to show. */
class StoppedError extends Error {
  constructor() {
    super('Stopped');
    this.name = 'StoppedError';
  }
}

/** A proxy or network failure that usually clears in a moment (a rolling deploy, a dropped connection). */
function isTransient(err: any): boolean {
  return answerWasLost(err) || isTransientReadError(err) || /timed out/i.test(String(err?.message));
}

/** Run a call, and once more after a short pause when it failed transiently. Never used for logouts: 5xx keeps the session. */
async function retryTransient<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransient(err)) throw err;
    await new Promise((r) => setTimeout(r, 400));
    return fn();
  }
}

const MODES_SET = new Set<AiMode>(['ask', 'plan', 'agent']);

/** The structured extras of a turn, as saved with it (#161). Kept small: previews are cut. */
function messageMetadata(m: Message): Record<string, unknown> | null {
  if (!m.agentSteps?.length && !m.agentRequest && !m.project) return null;
  return {
    ...(m.project ? { project: m.project } : {}),
    ...(m.agentSteps?.length
      ? {
          agentSteps: m.agentSteps.slice(0, 10).map((st) => ({
            ...st,
            sql: st.sql.slice(0, 4000),
            preview: st.preview ? st.preview.slice(0, 1500) : undefined,
            error: st.error ? st.error.slice(0, 1000) : undefined,
          })),
        }
      : {}),
    ...(m.agentRequest ? { agentRequest: m.agentRequest.slice(0, 4000) } : {}),
    ...(m.agentPlan ? { agentPlan: m.agentPlan.slice(0, 8000) } : {}),
  };
}

function toServerMessage(m: Message) {
  return { role: m.role, content: m.content, mode: m.mode ?? null, metadata: messageMetadata(m) };
}

/** A saved turn back into the panel's shape; null mode/metadata (older turns) simply stay absent. */
function fromServerMessage(m: { id: string; role: string; content: string; mode?: string | null; metadata?: Record<string, unknown> | null }): Message {
  const out: Message = { id: m.id, role: m.role === 'user' ? 'user' : 'assistant', content: m.content };
  if (m.mode && MODES_SET.has(m.mode as AiMode)) out.mode = m.mode as AiMode;
  const meta = m.metadata && typeof m.metadata === 'object' ? m.metadata : null;
  if (meta && Array.isArray(meta.agentSteps)) {
    out.agentSteps = (meta.agentSteps as AgentStep[])
      .filter((st) => st && typeof st.sql === 'string')
      .map((st) =>
        // Never offer to run a saved write again: whether it ran after this was saved is unknown.
        st.status === 'pending' ? { ...st, status: 'cancelled' as const, restored: true } : st,
      );
  }
  const project = savedProject(meta?.project);
  if (project) out.project = project;
  if (meta && typeof meta.agentRequest === 'string') out.agentRequest = meta.agentRequest;
  if (meta && typeof meta.agentPlan === 'string') out.agentPlan = meta.agentPlan;
  return out;
}

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** The start of the first question; null for a chat that has none yet. */
function getSessionTitle(session: ChatSession): string | null {
  const first = session.messages.find((m) => m.role === 'user');
  if (!first) return null;
  return first.content.length > 22 ? first.content.slice(0, 22) + '…' : first.content;
}

/**
 * Read whatever history the browser still holds.
 *
 * The server is where history lives now; this is only read once, to carry a
 * person's existing conversations up the first time they sign in after the
 * change, and the key is cleared afterwards so it cannot drift.
 */
function readLegacySessions(key: string): ChatSession[] {
  try {
    const raw = readPreference(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatSession[];
    return Array.isArray(parsed) ? parsed.filter((s) => s?.messages?.length) : [];
  } catch {
    return [];
  }
}

function extractSQLBlocks(text: string): string[] {
  const regex = /```sql\n?([\s\S]*?)```/gi;
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const sql = match[1].trim();
    if (sql) blocks.push(sql);
  }
  return blocks;
}

// ── Mode config ────────────────────────────────────────────────────────────────
const MODES: { id: AiMode; icon: React.ElementType }[] = [
  { id: 'ask', icon: MessageCircle },
  { id: 'plan', icon: ClipboardList },
  { id: 'agent', icon: Zap },
];

/** Keys of assistant.suggestion. */
function getSuggestions(mode: AiMode, page?: string, hasTables?: boolean) {
  void page;
  if (mode === 'ask') {
    if (hasTables) {
      return ['tables', 'rls', 'indexes'] as const;
    }
    return ['whatCanDo', 'connect'] as const;
  }
  if (mode === 'plan') {
    if (hasTables) {
      return ['migrationPlan', 'softDelete'] as const;
    }
    return ['newSchema', 'auth'] as const;
  }
  if (hasTables) {
    return ['analyze', 'missingIndexes'] as const;
  }
  return ['review', 'healthCheck'] as const;
}

// ── Main component ────────────────────────────────────────────────────────────
export function AiAssistantV2() {
  const ta = useTranslations('assistant');
  const tProject = useTranslations('assistant.project');
  const tError = useTranslations('assistant.error');
  const tConfirmRun = useTranslations('assistant.confirmRun');
  const tHandoff = useTranslations('assistant.handoff');
  const tErrors = useTranslations('errors');
  const tPanel = useTranslations('shell.sidePanel');
  const pathname = usePathname();
  const { activeTeamId, profile } = useActiveTeam();

  // ── Visibility ──────────────────────────────────────────────────────────
  const [open, setOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    // With no saved choice the panel starts open only where it leaves the page room (it docks beside the page from md up).
    return (readPreference('basefyio_ai_open') ?? String(isAiPanelDocked(window.innerWidth) && !guidePanelOpenNow())) === 'true';
  });
  const openRef = useRef(open);
  openRef.current = open;

  // The guide and this panel share one slot: when the guide opens, this one closes; the width is shared too.
  useEffect(() => {
    const onGuideOpened = () => {
      setOpen(false);
      savePreference('basefyio_ai_open', 'false');
    };
    const onWidth = () => {
      const w = parseInt(readPreference('basefyio_ai_width') || '', 10);
      if (Number.isFinite(w)) setSidebarWidth(Math.min(Math.max(w, 280), 760));
    };
    window.addEventListener(GUIDE_OPENED_EVENT, onGuideOpened);
    window.addEventListener(PANEL_WIDTH_EVENT, onWidth);
    return () => {
      window.removeEventListener(GUIDE_OPENED_EVENT, onGuideOpened);
      window.removeEventListener(PANEL_WIDTH_EVENT, onWidth);
    };
  }, []);

  // ── Resizable width ──────────────────────────────────────────────────────
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 380;
    return parseInt(readPreference('basefyio_ai_width') || '380', 10);
  });
  const isDragging = useRef(false);
  const dragStartX = useRef(0);
  const dragStartWidth = useRef(380);

  // Publish the docked width so the What's New card stays clear of the panel on desktop.
  useEffect(
    () => publishAiDockWidth(document.documentElement, open ? sidebarWidth : AI_CLOSED_STRIP_PX),
    [open, sidebarWidth],
  );
  // The page guide steps aside while this panel is open on a viewport too narrow for both (below 1440 px).
  useEffect(() => {
    setAiPanelOpenSignal(open);
    return () => setAiPanelOpenSignal(false);
  }, [open]);

  const onDragStart = useCallback((e: React.MouseEvent) => {
    isDragging.current = true;
    dragStartX.current = e.clientX;
    dragStartWidth.current = sidebarWidth;
    e.preventDefault();
  }, [sidebarWidth]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const delta = dragStartX.current - e.clientX;
      const next = Math.min(Math.max(dragStartWidth.current + delta, 280), 760);
      setSidebarWidth(next);
    };
    const onUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        savePreference('basefyio_ai_width', dragStartWidth.current.toString());
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
  }, []);

  // ── Storage key: per user + per team ─────────────────────────────────────
  // e.g. "basefyio_ai_sessions_abc123_team456"
  // null means we don't have user/team info yet — sessions are not persisted.
  const storageKey = profile?.id && activeTeamId
    ? `basefyio_ai_sessions_${profile.id}_${activeTeamId}`
    : null;
  /** Which conversation was open, so a reload or a hard navigation comes back to it. */
  const activeKey = profile?.id && activeTeamId ? `basefyio_ai_v2_active_${profile.id}_${activeTeamId}` : null;

  // Track the previous key so we know when to reload sessions
  const prevStorageKeyRef = useRef<string | null>(null);

  // ── Sessions ─────────────────────────────────────────────────────────────
  const draftSession = (): ChatSession => ({ id: genId(), serverId: null, messages: [] });
  const [sessions, setSessions] = useState<ChatSession[]>(() => [draftSession()]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => sessions[0].id);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  /** Turns already sent to the server (by local key), so a sync appends only what is new. */
  const syncedCountRef = useRef<Record<string, number>>({});
  /** Server rows being created, by local key: one create per conversation, however often it is asked for. */
  const creatingRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const uploadingRef = useRef<Set<string>>(new Set());
  const [syncTick, setSyncTick] = useState(0);

  /**
   * The server id of a conversation, creating its row first when it has none.
   * Resolves to null when the server cannot be reached; the panel still
   * answers and the next sync tries again.
   */
  const ensureServerSession = useCallback((localId: string): Promise<string | null> => {
    const s = sessionsRef.current.find((x) => x.id === localId);
    if (!s) return Promise.resolve(null);
    if (s.serverId) return Promise.resolve(s.serverId);
    if (!activeTeamId) return Promise.resolve(null);
    const inflight = creatingRef.current.get(localId);
    if (inflight) return inflight;
    const p = retryTransient(() => api.aiChat.createSession(activeTeamId))
      .then((created) => {
        syncedCountRef.current[localId] = 0;
        const attach = (list: ChatSession[]) =>
          list.map((x) => (x.id === localId ? { ...x, serverId: created.id } : x));
        sessionsRef.current = attach(sessionsRef.current);
        setSessions(attach);
        return created.id as string | null;
      })
      .catch(() => null)
      .finally(() => creatingRef.current.delete(localId));
    creatingRef.current.set(localId, p);
    return p;
  }, [activeTeamId]);

  // Load this person's history from the server. It is keyed to them by their
  // token, not by anything the browser supplies, so another account signing in
  // on the same machine sees its own conversations and not these.
  useEffect(() => {
    if (!storageKey || !activeTeamId) return;
    if (storageKey === prevStorageKeyRef.current) return;
    prevStorageKeyRef.current = storageKey;

    let cancelled = false;
    (async () => {
      try {
        let summaries = await retryTransient(() => api.aiChat.listSessions(activeTeamId));

        // First sign-in after history moved server-side: carry up whatever the
        // browser still holds, once, then forget it locally.
        if (summaries.length === 0) {
          const legacy = readLegacySessions(storageKey);
          for (const s of legacy.slice(-10)) {
            const created = await api.aiChat.createSession(activeTeamId);
            await api.aiChat.appendMessages(
              created.id,
              s.messages.map((m) => ({ role: m.role, content: m.content })),
            );
          }
          if (legacy.length) summaries = await api.aiChat.listSessions(activeTeamId);
        }
        try {
          localStorage.removeItem(storageKey);
        } catch {}

        if (cancelled) return;
        if (!summaries.length) {
          const fresh = draftSession();
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
          return;
        }

        // Oldest first, so the newest conversation ends up selected.
        const ordered = [...summaries].reverse();
        const full = await Promise.all(ordered.map((s) => retryTransient(() => api.aiChat.getSession(s.id))));
        if (cancelled) return;

        const loaded: ChatSession[] = full.map((s) => ({
          id: s.id,
          serverId: s.id,
          messages: s.messages.map(fromServerMessage),
        }));
        for (const s of loaded) syncedCountRef.current[s.id] = s.messages.length;
        let remembered: string | null = null;
        try {
          remembered = activeKey ? readPreference(activeKey) : null;
        } catch {}
        setSessions(loaded);
        setActiveSessionId(
          loaded.find((s) => s.serverId === remembered)?.id ?? loaded[loaded.length - 1].id,
        );
      } catch {
        // History is a convenience: if it cannot be fetched the assistant still
        // answers, so start a blank conversation rather than blocking the panel.
        if (!cancelled) {
          const fresh = draftSession();
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey, activeTeamId, activeKey]);

  // Remember the open conversation (its server id) for the next page load.
  useEffect(() => {
    if (!activeKey) return;
    const serverId = sessions.find((s) => s.id === activeSessionId)?.serverId;
    if (!serverId) return;
    try {
      savePreference(activeKey, serverId);
    } catch {}
  }, [activeKey, activeSessionId, sessions]);

  // Push new turns up as they settle. Only the tail is sent, and only under a
  // server id: a conversation without one gets its row created first.
  useEffect(() => {
    if (!activeTeamId) return;
    const timer = setTimeout(() => {
      for (const s of sessions) {
        const already = syncedCountRef.current[s.id] ?? 0;
        // A reply that is still streaming in is saved once it settles, not half-written.
        const firstStreaming = s.messages.findIndex((m) => m.streaming);
        const settled = firstStreaming === -1 ? s.messages.length : firstStreaming;
        if (settled <= already) continue;
        if (!s.serverId) {
          // Creating the row updates `sessions`, which runs this again to upload.
          void ensureServerSession(s.id);
          continue;
        }
        if (uploadingRef.current.has(s.id)) continue;
        const serverId = s.serverId;
        const pending = s.messages.slice(already, settled).map(toServerMessage);
        syncedCountRef.current[s.id] = settled;
        uploadingRef.current.add(s.id);
        api.aiChat
          .appendMessages(serverId, pending)
          .catch((err: any) => {
            if (err?.status === 404) {
              // The row is gone (closed in another tab, or aged out past the cap):
              // file the whole conversation under a new one instead of failing forever.
              syncedCountRef.current[s.id] = 0;
              setSessions((prev) => prev.map((x) => (x.id === s.id && x.serverId === serverId ? { ...x, serverId: null } : x)));
            } else {
              // Let a later pass retry from where this one left off.
              syncedCountRef.current[s.id] = already;
              if (isTransient(err)) setTimeout(() => setSyncTick((t) => t + 1), 2000);
            }
          })
          .finally(() => uploadingRef.current.delete(s.id));
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [sessions, activeTeamId, ensureServerSession, syncTick]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  const messages = activeSession?.messages ?? [];
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;

  /** Change one conversation's turns; a reply keeps going to the tab it was asked in. */
  const updateSession = useCallback((sessionId: string, updater: (prev: Message[]) => Message[]) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, messages: updater(s.messages) } : s)),
    );
  }, []);

  const setMessages = useCallback((updater: (prev: Message[]) => Message[]) => {
    updateSession(activeSessionId, updater);
  }, [activeSessionId, updateSession]);

  // A new conversation is a local draft until its first turn; the row is made
  // then (and awaited before any turn is filed), so empty tabs leave nothing behind.
  const newChat = useCallback(() => {
    const emptyDraft = sessionsRef.current.find((s) => !s.serverId && s.messages.length === 0);
    if (emptyDraft) {
      setActiveSessionId(emptyDraft.id);
      return;
    }
    const draft = draftSession();
    setSessions((prev) => [...prev, draft]);
    setActiveSessionId(draft.id);
  }, []);

  /** Start the open tab over: its saved conversation is deleted, the tab stays. */
  const clearActiveChat = useCallback(() => {
    const target = sessionsRef.current.find((s) => s.id === activeSessionId);
    if (!target) return;
    if (target.serverId) api.aiChat.deleteSession(target.serverId).catch(() => {});
    syncedCountRef.current[target.id] = 0;
    setSessions((prev) => prev.map((s) => (s.id === target.id ? { ...s, serverId: null, messages: [] } : s)));
  }, [activeSessionId]);

  const closeSession = useCallback(
    async (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      // Deleting a chat removes the saved conversation: ask before dropping one
      // that has anything in it.
      const target = sessions.find((s) => s.id === id);
      if (target?.messages.length && !(await confirmDialog({
        title: ta('confirm.deleteTitle'),
        description: ta('confirm.deleteDescription'),
        confirmText: ta('confirm.deleteConfirm'),
        destructive: true,
      }))) return;
      if (target?.serverId) api.aiChat.deleteSession(target.serverId).catch(() => {});
      delete syncedCountRef.current[id];
      setSessions((prev) => {
        if (prev.length === 1) {
          const fresh = draftSession();
          setActiveSessionId(fresh.id);
          return [fresh];
        }
        const next = prev.filter((s) => s.id !== id);
        if (activeSessionId === id) setActiveSessionId(next[next.length - 1].id);
        return next;
      });
    },
    [activeSessionId, sessions, ta],
  );

  // ── Mode ─────────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<AiMode>(() => {
    if (typeof window === 'undefined') return 'ask';
    return (readPreference('basefyio_ai_mode') as AiMode) ?? 'ask';
  });
  const [modeOpen, setModeOpen] = useState(false);
  const modeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (modeRef.current && !modeRef.current.contains(e.target as Node)) setModeOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const changeMode = (m: AiMode) => {
    setMode(m);
    savePreference('basefyio_ai_mode', m);
    setModeOpen(false);
  };

  // ── AI context ────────────────────────────────────────────────────────────
  const [context, setContext] = useState<AiContext>({});
  // Asked up front so a plan without the assistant shows it before anything is typed (#301).
  const [aiAvailability, setAiAvailability] = useAiAvailability(context.projectId, open);
  const aiLocked = aiAvailability?.available === false;
  const [contextLoading, setContextLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [runningSQL, setRunningSQL] = useState<string | null>(null);
  const [input, setInput] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return sessionStorage.getItem('basefyio_ai_v2_draft') ?? '';
    } catch {
      return '';
    }
  });
  // An unsent message survives a reload or a hard navigation in this browser tab.
  useEffect(() => {
    try {
      if (input) sessionStorage.setItem('basefyio_ai_v2_draft', input.slice(0, 20_000));
      else sessionStorage.removeItem('basefyio_ai_v2_draft');
    } catch {}
  }, [input]);
  /** The request in flight; Stop aborts it, and so does closing the panel's page. */
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  /** The message list; it follows a streaming reply only while the reader is at its bottom. */
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  /** Short status for screen readers ("Reply ready", "Stopped"); the streamed text itself is not announced token by token. */
  const [announcement, setAnnouncement] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  // Page context
  useEffect(() => {
    if (!pathname) return;
    const projectMatch = pathname.match(/\/dashboard\/projects\/([^/]+)/);
    const projectId = projectMatch?.[1];
    if (projectId && projectId !== 'undefined') {
      const subPage = pathname.includes('/sql') ? 'sql'
        : pathname.includes('/tables') ? 'tables'
        : pathname.includes('/auth') ? 'auth'
        : pathname.includes('/storage') ? 'storage'
        : pathname.includes('/connect') ? 'connect'
        : pathname.includes('/logs') ? 'logs'
        : 'project-detail';
      setContext((p) => (p.projectId === projectId && p.page === subPage) ? p : { ...(p.projectId === projectId ? p : {}), projectId, page: subPage });
    } else if (pathname === '/dashboard/projects') {
      setContext({ page: 'projects' });
    } else {
      setContext({ page: 'dashboard' });
    }
  }, [pathname]);

  // The assistant's project name and table list are read once per project, after the page's own
  // requests, not on every menu click (they used to compete with the page for the connection).
  const contextProjectId = context.projectId;
  useEffect(() => {
    if (!contextProjectId) return;
    let cancelled = false;
    const t = setTimeout(() => {
      Promise.all([
        api.projects.get(contextProjectId).catch(() => null),
        api.projects.tables(contextProjectId).catch(() => []),
      ]).then(([project, tables]) => {
        if (cancelled) return;
        setContext((p) => ({ ...p, projectName: project?.name, tables: (tables as any[]).map((t: any) => t.name) }));
      });
    }, 2500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [contextProjectId]);

  useEffect(() => {
    if (context.page === 'projects' && activeTeamId) {
      api.projects.list(activeTeamId, { sizes: false })
        .then((ps) => setContext((p) => ({ ...p, allProjects: ps.map((x) => ({ id: x.id, name: x.name })) })))
        .catch(() => {});
    }
  }, [context.page, activeTeamId]);

  const onMessagesScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    pinnedRef.current = pinned;
    setShowJump((v) => (v === !pinned ? v : !pinned));
  }, []);
  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowJump(false);
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
  }, []);
  // Opening the panel or switching tabs starts at the latest message.
  useEffect(() => {
    if (open) pinnedRef.current = true;
  }, [open, activeSessionId]);
  // Follow new text only while pinned: scrolling up to read stops the follow, scrolling back down resumes it.
  useEffect(() => {
    if (!open || !pinnedRef.current) return;
    const id = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [messages, open, agentStatus, activeSessionId]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 150);
  }, [open, activeSessionId]);

  // Smart project context from mention
  const loadProjectContext = useCallback(async (text: string): Promise<AiContext> => {
    // On a project's page that project is meant. On the list, the one named last stays until another is named.
    if (context.projectId && context.page !== 'projects') return context;
    const found = mentionedProject(text, context.allProjects ?? []);
    if (!found || found.id === context.projectId) return context;
    setContextLoading(true);
    try {
      const [project, tables] = await Promise.all([
        api.projects.get(found.id).catch(() => null),
        api.projects.tables(found.id).catch(() => []),
      ]);
      const loaded: AiContext = { ...context, projectId: found.id, projectName: project?.name ?? found.name, tables: (tables as any[]).map((t: any) => t.name) };
      setContext(loaded);
      return loaded;
    } catch { return context; }
    finally { setContextLoading(false); }
  }, [context]);

  // Agent loop. Reads run on their own over the read-only path; from the first
  // statement that changes data or schema onwards, everything waits for approval.
  const summarizeAgentRun = useCallback(async (
    userMessage: string,
    planReply: string,
    steps: AgentStep[],
    ctx: AiContext,
    history: { role: 'user' | 'assistant'; content: string }[],
  ): Promise<string> => {
    const summaries = steps.map((st, i) => {
      const head = `--- Statement ${i + 1} (${st.status ?? 'ran'}) ---\n${st.sql}`;
      if (st.status === 'failed') return `${head}\n\nFAILED, nothing was changed: ${st.error}`;
      if (st.status === 'pending') return `${head}\n\nNOT RUN: waiting for the user's approval.`;
      if (st.status === 'skipped') return `${head}\n\nNOT RUN: an earlier statement failed.`;
      if (st.status === 'cancelled') return `${head}\n\nNOT RUN: the user cancelled it.`;
      return st.write
        ? `${head}\n\nSucceeded, ${st.rows} row${st.rows === 1 ? '' : 's'} affected. Returned: ${st.preview ?? '[]'}`
        : `${head}\n\nResult (${st.rows} rows):\n${st.preview ?? '[]'}`;
    });
    const feedbackMsg =
      `These are the real outcomes of the statements. ${outcomeSentence(steps)}\n` +
      `Answer the user's request ("${userMessage}") strictly from them. Start with what failed or did not run, if anything. ` +
      `Never say a failed, skipped, cancelled or pending statement took effect, never invent row counts, and do not generate new SQL.\n\n` +
      summaries.join('\n\n');
    const { reply, aborted } = await api.ai.chatStream(feedbackMsg,
      [...history.slice(-6), { role: 'user', content: userMessage }, { role: 'assistant', content: planReply }],
      { ...ctx, mode: 'agent' },
      { signal: abortRef.current?.signal });
    if (aborted) throw new StoppedError();
    return reply;
  }, []);

  /**
   * Runs given statements the agent way: reads on their own over the read-only
   * path; from the first change onwards everything waits for approval. Used by
   * the agent loop and by a Plan → Agent handoff (the plan's own SQL, as shown).
   */
  const runAgentSteps = useCallback(async (
    userMessage: string,
    planReply: string,
    sqlBlocks: string[],
    ctx: AiContext,
    history: { role: 'user' | 'assistant'; content: string }[],
    /** Shown instead of the plan while changes wait (a handoff: the plan is already on screen). */
    awaitingText?: string,
  ): Promise<{ content: string; agentSteps?: AgentStep[]; awaiting: boolean; planReply: string }> => {
    const signal = abortRef.current?.signal;
    if (!ctx.projectId) return { content: ta('reply.openProject'), awaiting: false, planReply };
    const agentSteps: AgentStep[] = [];
    let blocked = false;
    for (let i = 0; i < sqlBlocks.length; i++) {
      if (signal?.aborted) throw new StoppedError();
      const sql = sqlBlocks[i];
      const write = !isReadStatement(sql);
      if (blocked || write) {
        blocked = true;
        agentSteps.push({ sql, rows: 0, status: 'pending', write, publicWrite: grantsPublicWrite(sql) });
        continue;
      }
      setAgentStatus(ta('status.readOnly', { step: String(i + 1), total: String(sqlBlocks.length) }));
      try {
        // The server runs it in a READ ONLY transaction and rolls it back.
        const result = await api.sql.execute(ctx.projectId, sql, { readOnly: true });
        const rows = result.rowCount ?? result.rows?.length ?? 0;
        agentSteps.push({ sql, rows, preview: JSON.stringify(result.rows?.slice(0, 20) ?? []), status: 'ran', write: false });
      } catch (err: any) {
        const msg = String(err?.message ?? err);
        if (/read-only sql accepts|read-only transaction/i.test(msg)) {
          // Not a read after all: it needs approval like any other change.
          blocked = true;
          agentSteps.push({ sql, rows: 0, status: 'pending', write: true, publicWrite: grantsPublicWrite(sql) });
        } else {
          agentSteps.push({ sql, rows: 0, error: msg, status: 'failed', write: false });
        }
      }
    }

    if (agentSteps.some((st) => st.status === 'pending')) {
      // Nothing that changes the database has run. Show the plan and wait.
      return { content: awaitingText ?? planReply, agentSteps, awaiting: true, planReply };
    }
    setAgentStatus(ta('status.analyzing'));
    const final = await summarizeAgentRun(userMessage, planReply, agentSteps, ctx, history);
    return { content: final, agentSteps, awaiting: false, planReply };
  }, [summarizeAgentRun, ta]);

  const runAgentLoop = useCallback(async (
    userMessage: string,
    ctx: AiContext,
    history: { role: 'user' | 'assistant'; content: string }[],
  ): Promise<{ content: string; agentSteps?: AgentStep[]; awaiting: boolean; planReply: string }> => {
    setAgentStatus(ta('status.generating'));
    const signal = abortRef.current?.signal;
    const { reply: planReply, aborted } = await api.ai.chatStream(userMessage, history, { ...ctx, mode: 'agent' }, { signal });
    if (aborted) throw new StoppedError();
    const sqlBlocks = extractSQLBlocks(planReply).slice(0, 5);
    if (sqlBlocks.length === 0 || !ctx.projectId) return { content: planReply, awaiting: false, planReply };
    return runAgentSteps(userMessage, planReply, sqlBlocks, ctx, history);
  }, [runAgentSteps, ta]);

  /** Runs the approved statements in order; the first failure stops the rest. */
  const approveAgentSteps = useCallback(async (messageId: string) => {
    const msg = messagesRef.current.find((m) => m.id === messageId);
    const ctx = context;
    if (!msg?.agentSteps || !ctx.projectId || loading) return;
    const elsewhere = otherProjectNotice(msg.project, ctx.projectId, tProject);
    if (elsewhere) {
      toast.error(elsewhere);
      return;
    }
    const steps = msg.agentSteps.map((st) => ({ ...st }));
    const pending = steps.filter((st) => st.status === 'pending');
    if (pending.length === 0) return;
    if (pending.some((st) => st.publicWrite)) {
      const ok = await confirmDialog({
        title: ta('confirm.publicWriteTitle'),
        description: ta('confirm.publicWriteDescription'),
        confirmText: ta('confirm.publicWriteConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      let failed = false;
      for (let i = 0; i < steps.length; i++) {
        const st = steps[i];
        if (st.status !== 'pending') continue;
        // Stop between statements: the ones not started yet do not run.
        if (controller.signal.aborted) { st.status = 'cancelled'; continue; }
        if (failed) { st.status = 'skipped'; continue; }
        setAgentStatus(ta('status.approved', { step: String(i + 1), total: String(steps.length) }));
        try {
          const result = await api.sql.execute(ctx.projectId, st.sql);
          st.rows = result.rowCount ?? result.rows?.length ?? 0;
          st.preview = JSON.stringify(result.rows?.slice(0, 20) ?? []);
          st.status = 'ran';
        } catch (err: any) {
          st.error = String(err?.message ?? err);
          st.status = 'failed';
          failed = true;
        }
      }
      // The approval card keeps the outcome; the answer below is written from it.
      setMessages((p) => p.map((m) => (m.id === messageId ? { ...m, agentSteps: steps } : m)));
      setAgentStatus(ta('status.analyzing'));
      const history = messagesRef.current.slice(-12).map((m) => ({ role: m.role, content: m.content }));
      const final = await summarizeAgentRun(msg.agentRequest ?? '', msg.agentPlan ?? msg.content, steps, ctx, history);
      setMessages((p) => [...p, { id: genId(), role: 'assistant', content: final, mode: 'agent', ...answerProject(ctx) }]);
    } catch (err: any) {
      if (!(err instanceof StoppedError)) toast.error(ta('run.aiError', { message: errorText(err, tErrors, { fallback: String(err) }) }));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      setAgentStatus(null);
    }
  }, [context, loading, setMessages, summarizeAgentRun, ta, tProject, tErrors]);

  const cancelAgentSteps = useCallback((messageId: string) => {
    setMessages((p) => p.map((m) => (m.id === messageId && m.agentSteps
      ? { ...m, agentSteps: m.agentSteps.map((st) => (st.status === 'pending' ? { ...st, status: 'cancelled' as const } : st)) }
      : m)));
  }, [setMessages]);

  // Send
  const selectedMode = mode;
  const sendMessage = useCallback(async (
    text: string,
    opts?: {
      /** This turn's mode when it differs from the selector (a handoff switches it in the same click). */
      mode?: AiMode;
      /** Plan → Agent: run the plan's own SQL instead of asking the model for new statements. */
      handoff?: { plan: string; sql: string[]; request: string };
    },
  ) => {
    const trimmed = text.trim();
    if (!trimmed || loading || aiLocked) return;
    const mode = opts?.mode ?? selectedMode;
    const handoff = opts?.handoff;
    const historyBefore = messagesRef.current
      .filter((m) => !m.streaming)
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));
    // The reply goes to the tab it was asked in, even if another tab is opened meanwhile.
    const sessionId = activeSessionId;
    const setMessages = (updater: (prev: Message[]) => Message[]) => updateSession(sessionId, updater);
    setMessages((p) => [...p, { id: genId(), role: 'user', content: trimmed, mode }]);
    setInput('');
    setLoading(true);
    // Sending is a request to see the answer: follow it again even if the reader had scrolled up.
    pinnedRef.current = true;
    setShowJump(false);
    setAnnouncement(ta('announce.generating'));
    // The conversation's server row exists before any of its turns is filed.
    const serverSession = ensureServerSession(sessionId);
    const controller = new AbortController();
    abortRef.current = controller;
    const replyId = genId();
    let deltaFrame = 0;
    const notify = () => {
      if (!openRef.current) {
        dispatchbasefyioNotification({
          type: 'ai',
          title: ta('notify.title'),
          message: ta('notify.message'),
        });
      }
    };
    try {
      const [ctx] = await Promise.all([loadProjectContext(trimmed), serverSession]);
      const history = historyBefore;
      if (mode === 'agent') {
        const { content, agentSteps, awaiting, planReply } = handoff?.sql.length
          ? await runAgentSteps(handoff.request, handoff.plan, handoff.sql, ctx, history,
            ta('reply.handoffAwaiting'))
          : await runAgentLoop(trimmed, ctx, history);
        setMessages((p) => [...p, {
          id: genId(), role: 'assistant', content, mode, agentSteps, ...answerProject(ctx),
          ...(awaiting ? { agentRequest: handoff?.sql.length ? handoff.request : trimmed, agentPlan: planReply } : {}),
        }]);
        setAnnouncement(awaiting ? ta('announce.waiting') : ta('announce.ready'));
        notify();
      } else {
        // One bubble that fills in as the reply streams; it is saved once it settles.
        setMessages((p) => [...p, { id: replyId, role: 'assistant', content: '', mode, streaming: true, ...answerProject(ctx) }]);
        // At most one render per frame while text streams in: each render re-parses the whole reply.
        let pending: string | null = null;
        const flushDelta = () => {
          deltaFrame = 0;
          if (pending === null) return;
          const full = pending;
          pending = null;
          setMessages((p) => p.map((m) => (m.id === replyId ? { ...m, content: full } : m)));
        };
        const result = await api.ai.chatStream(trimmed, history, { ...ctx, mode }, {
          signal: controller.signal,
          onDelta: (full) => {
            pending = full;
            if (!deltaFrame) deltaFrame = requestAnimationFrame(flushDelta);
          },
        });
        cancelAnimationFrame(deltaFrame);
        deltaFrame = 0;
        let content = result.reply;
        if (result.aborted) content = content ? `${content}\n\n${ta('reply.stopped')}` : '';
        else if (result.incomplete) content = `${content}\n\n${ta('reply.cutOff')}`.trim();
        setMessages((p) =>
          content
            ? p.map((m) => (m.id === replyId ? { ...m, content, streaming: false } : m))
            : p.filter((m) => m.id !== replyId),
        );
        setAnnouncement(result.aborted ? ta('announce.stopped') : result.incomplete ? ta('announce.cutOff') : ta('announce.ready'));
        if (!result.aborted) notify();
      }
    } catch (err: any) {
      if (deltaFrame) cancelAnimationFrame(deltaFrame);
      // Whatever went wrong, a half-written bubble does not stay "streaming".
      setMessages((p) =>
        p
          .map((m) => (m.id === replyId ? { ...m, streaming: false } : m))
          .filter((m) => m.id !== replyId || m.content),
      );
      setAnnouncement(err instanceof StoppedError ? ta('announce.stopped') : ta('announce.failed'));
      if (!(err instanceof StoppedError)) {
        // The refusal is part of the conversation: the message never sits there unanswered (#352).
        setMessages((p) => [...p, { id: genId(), role: 'assistant', content: aiErrorText(err, tError, tErrors), mode }]);
        setAiAvailability((a) => availabilityAfterError(a, err, tError, tErrors));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      setAgentStatus(null);
    }
  }, [activeSessionId, aiLocked, ensureServerSession, loading, loadProjectContext, selectedMode, runAgentLoop, runAgentSteps, setAiAvailability, updateSession, ta, tError, tErrors]);

  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;

  /**
   * Plan → Agent (#161 stage 4): switch to Agent mode and run this plan's own
   * SQL in order. Reads run on their own; changes wait for approval. A plan with
   * no SQL is handed over as a request, with the plan in the history the model sees.
   */
  const handOffPlan = useCallback((messageId: string) => {
    if (loading || aiLocked) return;
    const turns = messagesRef.current;
    const prepared = prepareHandoff(turns, turns.findIndex((m) => m.id === messageId), tHandoff);
    if (!prepared.ok) {
      toast.error(prepared.reason);
      return;
    }
    const plan = turns.find((m) => m.id === messageId)!;
    const elsewhere = otherProjectNotice(plan.project, contextProjectId, tProject);
    if (elsewhere) {
      toast.error(elsewhere);
      return;
    }
    changeMode('agent');
    void sendMessageRef.current(prepared.text, {
      mode: 'agent',
      handoff: prepared.sql.length ? { plan: plan.content, sql: prepared.sql, request: prepared.request } : undefined,
    });
  }, [aiLocked, contextProjectId, loading, tHandoff, tProject]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKbAiSend = (e: Event) => {
      const detail = (e as CustomEvent<BasefyioAiSendDetail>).detail;
      const msg = detail?.message?.trim();
      if (!msg) return;
      setOpen(true);
      savePreference('basefyio_ai_open', 'true');
      closeGuidePanel();
      const m = detail.mode;
      if (m === 'ask' || m === 'plan' || m === 'agent') {
        setMode(m);
        savePreference('basefyio_ai_mode', m);
      }
      const run = () => {
        if (detail.send === false) {
          // Prefill only: the user reads and sends it, so nothing is spent on AI usage unasked.
          setInput(msg);
          setTimeout(() => inputRef.current?.focus(), 150);
          return;
        }
        void sendMessageRef.current(msg);
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => setTimeout(run, 0));
      } else {
        setTimeout(run, 0);
      }
    };
    window.addEventListener(BASEFYIO_AI_SEND_EVENT, onKbAiSend as EventListener);
    return () => window.removeEventListener(BASEFYIO_AI_SEND_EVENT, onKbAiSend as EventListener);
  }, []);

  const runSQL = useCallback(async (sql: string) => {
    if (!context.projectId) {
      toast.error(ta('run.openProject'));
      return;
    }
    const projectId = context.projectId;
    setRunningSQL(sql);
    try {
      // One confirm-before-write model (#161 stage 5): a read runs at once over the
      // read-only path; anything that changes the database is confirmed first, also a
      // "read" the server refuses as a change (`SELECT wipe_data()`). Same in Ask and Plan.
      const result = await runPanelSql(sql, {
        execute: (q, readOnly) => api.sql.execute(projectId, q, readOnly ? { readOnly: true } : undefined),
        confirm: (c) => confirmDialog({
          ...c,
          description: context.projectName ? ta('confirm.runsOn', { description: c.description, project: context.projectName }) : c.description,
        }),
        t: tConfirmRun,
      });
      if (!result) return;
      const rows = result.rowCount ?? 0;
      toast.success(ta('run.finished', { count: rows }));
      // A result set reads as a table, in the panel and in the history the model sees.
      const preview = result.rows?.length
        ? resultTableMarkdown(result.rows, result.fields)
        : ta('run.ok');
      setMessages((p) => [
        ...p,
        { id: genId(), role: 'assistant', content: `${ta('run.result', { count: rows })}\n\n${preview}`, mode, ...answerProject(context) },
      ]);
    } catch (err: any) {
      const errMsg = (err?.message ?? String(err)).trim();
      const summary = errMsg.toLowerCase().startsWith('sql error')
        ? errMsg
        : ta('run.sqlError', { message: errMsg });
      toast.error(summary, {
        duration: 20_000,
        action: {
          label: ta('run.sendToChat'),
          onClick: () => {
            dispatchbasefyioAiMessage({
              message: buildSqlRunErrorPrompt(sql, errMsg),
              mode: 'ask',
            });
          },
        },
      });
    }
    finally { setRunningSQL(null); }
  }, [context, mode, setMessages, ta, tConfirmRun]);

  const currentMode = MODES.find((m) => m.id === mode)!;
  const suggestions = getSuggestions(mode, context.page, (context.tables?.length ?? 0) > 0);
  const hasProject = !!context.projectId;

  const toggle = () => {
    const n = !open;
    setOpen(n);
    savePreference('basefyio_ai_open', n ? 'true' : 'false');
    if (n) closeGuidePanel();
  };

  // ── Closed state ──────────────────────────────────────────────────────────
  if (!open) {
    return (
      <div data-tour="shell-ai-v2" className="w-10 shrink-0 border-l bg-card flex flex-col items-center py-5 max-md:fixed max-md:bottom-2 max-md:right-2 max-md:z-30 max-md:h-9 max-md:w-9 max-md:justify-center max-md:rounded-full max-md:border max-md:py-0 max-md:shadow-float">
        <GuideRailButton />
        <button onClick={toggle} title={ta('panel.open')}
          className="flex flex-col items-center gap-2 rounded-lg p-2 hover:bg-accent transition-colors group">
          <Sparkles className="h-4 w-4 text-primary transition-transform" />
          <RailLabel>{tPanel('ai')}</RailLabel>
        </button>
      </div>
    );
  }

  // ── Open state ────────────────────────────────────────────────────────────
  return (
    <>
    {/* Below 1024 px the panel is a drawer over the page: the backdrop shows that and closes it. */}
    <SidePanelBackdrop onClose={toggle} className="z-30" />
    <div
      data-tour="shell-ai-v2"
      onKeyDown={(e) => {
        // Esc stops a reply in progress (the Stop button's shortcut); otherwise it is left to whatever else uses it.
        if (e.key === 'Escape' && loading && !e.defaultPrevented) {
          e.preventDefault();
          stop();
        }
      }}
      className={AI_PANEL_OPEN_CLASSES}
      style={{ '--ai-w': `${sidebarWidth}px` } as React.CSSProperties}
    >
      {/* Drag-to-resize handle */}
      <div
        onMouseDown={onDragStart}
        className="w-1 shrink-0 cursor-col-resize hover:bg-primary/40 transition-colors group relative"
        title={ta('panel.resize')}
      >
        <div className="absolute inset-y-0 left-0 w-4 -translate-x-1.5" />
      </div>

      {/* Sidebar body */}
      <div className="flex-1 border-l bg-card flex flex-col overflow-hidden min-w-0">

        {/* Header */}
        <div className="flex items-center gap-2.5 border-b px-3 py-2.5 shrink-0">
          <div className="flex h-6 w-6 items-center justify-center rounded-md border bg-muted">
            <Bot className="h-3.5 w-3.5 text-foreground" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold leading-tight truncate">
              basefyio AI
              {context.projectName && (
                <span className="ml-1.5 font-normal text-muted-foreground">· {context.projectName}</span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <GuideHeaderButton />
            <button type="button" onClick={newChat} title={ta('panel.newChat')} aria-label={ta('panel.newChat')}
              className="rounded p-1 hover:bg-accent transition-colors text-muted-foreground">
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={toggle} title={ta('panel.closeTitle')} aria-label={ta('panel.close')}
              className="ml-1 rounded border p-1 hover:bg-accent transition-colors text-muted-foreground">
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Session tabs */}
        <div
          ref={tabsRef}
          className="flex items-center gap-0.5 border-b px-1 py-1 overflow-x-auto scrollbar-none shrink-0 bg-muted/40"
          style={{ scrollbarWidth: 'none' }}
        >
          {sessions.map((session) => {
            const active = session.id === activeSessionId;
            const title = getSessionTitle(session) ?? ta('panel.newChat');
            return (
              <button
                key={session.id}
                onClick={() => setActiveSessionId(session.id)}
                className={`group flex items-center gap-1 rounded px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors shrink-0 ${
                  active
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
                }`}
              >
                <span className="max-w-[100px] truncate">{title}</span>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={ta('panel.deleteChatLabel', { title })}
                  title={ta('panel.deleteChatTitle')}
                  onClick={(e) => closeSession(session.id, e)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') closeSession(session.id, e as unknown as React.MouseEvent); }}
                  className={`ml-0.5 rounded p-0.5 transition-colors hover:bg-danger-subtle hover:text-danger-text ${
                    active
                      ? 'text-muted-foreground'
                      : 'text-transparent group-hover:text-muted-foreground'
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                </span>
              </button>
            );
          })}
          <button type="button" onClick={newChat} title={ta('panel.newChat')} aria-label={ta('panel.newChat')}
            className="ml-0.5 shrink-0 rounded p-1 hover:bg-background/60 transition-colors text-muted-foreground">
            <Plus className="h-3 w-3" />
          </button>
        </div>

        {/* Messages */}
        <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={onMessagesScroll}
          aria-label={ta('panel.conversation')}
          aria-busy={loading}
          className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0"
        >
          {messages.length === 0 && aiLocked && aiAvailability ? (
            <AiUpgradeCard availability={aiAvailability} />
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-4 px-2">
              <div className="flex h-11 w-11 items-center justify-center rounded-md border bg-muted">
                <currentMode.icon className="h-5 w-5 text-foreground" />
              </div>
              <div className="text-center">
                <p className="text-sm font-semibold">{ta('panel.modeHeading', { mode: currentMode.id })}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {hasProject && context.projectName
                    ? ta('panel.projectDescription', { project: context.projectName, description: ta(`mode.${currentMode.id}.description`) })
                    : ta(`mode.${currentMode.id}.description`)}
                </p>
              </div>
              {/* Project hint */}
              {context.page === 'projects' && !context.projectId && (context.allProjects?.length ?? 0) > 0 && (
                <div className="w-full rounded-lg border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text">
                  {ta.rich('panel.mentionHint', { name: context.allProjects![0].name, example: (chunks) => <em>{chunks}</em> })}
                </div>
              )}
              <div className="w-full space-y-1.5">
                {suggestions.map((key) => ta(`suggestion.${key}`)).map((s) => (
                  <button key={s} onClick={() => sendMessage(s)}
                    className="w-full rounded-lg border bg-background px-3 py-2 text-left text-xs hover:bg-accent transition-colors text-foreground/80 hover:text-foreground">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                canRunSQL={hasProject && msg.mode !== 'agent' && !otherProjectNotice(msg.project, context.projectId, tProject)}
                runningSQL={runningSQL}
                onRunSQL={runSQL}
                onResend={sendMessage}
                agentBusy={loading}
                onApproveAgent={() => void approveAgentSteps(msg.id)}
                onCancelAgent={() => cancelAgentSteps(msg.id)}
                onHandOff={hasProject && !aiLocked && !otherProjectNotice(msg.project, context.projectId, tProject) && canHandOffPlan(msg) ? () => handOffPlan(msg.id) : undefined}
                projectId={otherProjectNotice(msg.project, context.projectId, tProject) ? undefined : context.projectId}
                openProjectId={context.projectId}
                autoCheckSql={idx === messages.length - 1 && msg.role === 'assistant'}
                onAskFix={(sql, error) => void sendMessage(buildSqlValidationFixPrompt(sql, error))}
              />
            ))
          )}

          {/* Loading */}
          {(contextLoading || (loading && !messages.some((m) => m.streaming && m.content))) && (
            <div className="flex items-start gap-2">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border bg-muted">
                <Bot className="h-3.5 w-3.5 text-foreground" />
              </div>
              <div className="rounded-md rounded-tl-sm bg-muted px-3 py-2 flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground shrink-0" />
                <span className="text-xs text-muted-foreground">
                  {agentStatus ?? (contextLoading ? ta('panel.loadingData') : ta('panel.preparing'))}
                </span>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
        {showJump && messages.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={jumpToLatest}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 gap-1 bg-background shadow-float"
          >
            <ArrowDown aria-hidden />
            {ta('panel.jumpToLatest')}
          </Button>
        )}
        </div>
        <div role="status" aria-live="polite" className="sr-only">{announcement}</div>

        {/* Input area */}
        <div className={`border-t p-2.5 shrink-0 space-y-2 ${aiLocked && messages.length === 0 ? 'hidden' : ''}`}>
          {aiLocked && aiAvailability && <AiUnavailableNotice availability={aiAvailability} />}
          {/* Textarea */}
          <div className="rounded-md border bg-background focus-within:ring-1 focus-within:ring-primary/40">
            <textarea
              disabled={aiLocked}
              // Focused by code whenever the panel opens; that focus must not block an automatic tour.
              data-tour-autofocus=""
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input); }
              }}
              placeholder={ta(`mode.${currentMode.id}.placeholder`)}
              rows={2}
              className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm outline-none placeholder:text-muted-foreground max-h-36"
              style={{ fieldSizing: 'content' } as React.CSSProperties}
            />

            {/* Toolbar row */}
            <div className="flex items-center justify-between px-2 pb-2">
              {/* Mode selector */}
              <div ref={modeRef} className="relative">
                <button
                  onClick={() => setModeOpen((o) => !o)}
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors hover:bg-accent ${
                    mode === 'ask' ? 'border-link text-foreground bg-selected'
                    : mode === 'plan' ? 'border-info-border text-info-text bg-info-subtle'
                    : 'border-warning-border text-warning-text bg-warning-subtle'
                  }`}
                >
                  <currentMode.icon className="h-3 w-3" />
                  <span>{ta(`mode.${currentMode.id}.label`)}</span>
                  <ChevronDown className="h-2.5 w-2.5 opacity-60" />
                </button>

                {modeOpen && (
                  <div className="absolute bottom-full left-0 mb-1.5 w-52 rounded-md border bg-popover shadow-float overflow-hidden z-50">
                    {MODES.map((m) => {
                      const Icon = m.icon;
                      const active = mode === m.id;
                      return (
                        <button key={m.id} onClick={() => changeMode(m.id)}
                          className={`flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent ${active ? 'bg-accent' : ''}`}>
                          <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${
                            m.id === 'ask' ? 'text-info-text' : m.id === 'plan' ? 'text-info-text' : 'text-warning-text'
                          }`} />
                          <div>
                            <p className="text-xs font-semibold">{ta(`mode.${m.id}.label`)}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">{ta(`mode.${m.id}.description`)}</p>
                          </div>
                          {active && <div className="ml-auto mt-0.5 h-1.5 w-1.5 rounded-full bg-primary shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right: clear + send */}
              <div className="flex items-center gap-1">
                {messages.length > 0 && (
                  <button onClick={clearActiveChat} title={ta('panel.clearChat')}
                    className="rounded-md p-1.5 hover:bg-accent transition-colors text-muted-foreground">
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
                {loading ? (
                  <button
                    onClick={stop}
                    aria-label={ta('panel.stopLabel')}
                    aria-keyshortcuts="Escape"
                    title={ta('panel.stopTitle')}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border bg-background text-foreground hover:bg-accent transition-colors"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => sendMessage(input)}
                    disabled={aiLocked || !input.trim() || contextLoading}
                    aria-label={ta('panel.send')}
                    className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground disabled:opacity-40 hover:opacity-90 transition-opacity"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Agent hint */}
          {mode === 'agent' && hasProject && (
            <p className="text-xs text-center text-warning-text">
              {ta('panel.agentHint')}
            </p>
          )}
        </div>
      </div>
    </div>
    </>
  );
}

// ── Agent trace ────────────────────────────────────────────────────────────────
function AgentTrace({
  steps,
  busy = false,
  onApprove,
  onCancel,
  project,
  elsewhere,
}: {
  steps: AgentStep[];
  busy?: boolean;
  onApprove?: () => void;
  onCancel?: () => void;
  project?: AnswerProject;
  /** Set when another project is open: why the statements cannot run here. */
  elsewhere?: string | null;
}) {
  const t = useTranslations('assistant.trace');
  const tOutcome = useTranslations('assistant.outcome');
  const counts = stepCounts(steps);
  const awaiting = counts.pending > 0;
  // Pending changes are shown open: the user must see the SQL before approving it.
  const [expanded, setExpanded] = useState(awaiting);
  const statusOf = (st: AgentStep): AgentStepStatus => st.status ?? (st.error ? 'failed' : 'ran');
  return (
    <div className={`rounded-lg border text-xs overflow-hidden w-full ${awaiting ? 'border-warning-border bg-warning-subtle/40' : 'bg-background/60'}`}>
      <button onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-2 px-3 py-2 hover:bg-accent transition-colors">
        <Zap className="h-3 w-3 text-warning-text shrink-0" />
        <span className="font-medium flex-1 text-left text-xs">
          {awaiting ? t('awaitingHeading', { outcome: outcomeText(steps, tOutcome) }) : t('heading', { outcome: outcomeText(steps, tOutcome) })}
        </span>
        {expanded
          ? <ChevronUp className="h-3 w-3 text-muted-foreground" />
          : <ChevronDown className="h-3 w-3 text-muted-foreground" />}
      </button>
      {counts.failed > 0 && (
        <p className="border-t px-3 py-1.5 text-xs font-medium text-danger-text">
          {t('failedNote', { count: counts.failed })}
        </p>
      )}
      {expanded && (
        <div className="border-t divide-y">
          {steps.map((step, i) => {
            const st = statusOf(step);
            const tone = st === 'failed' ? 'text-danger-text' : st === 'ran' ? 'text-success-text' : 'text-warning-text';
            return (
              <div key={i} className="px-3 py-2 space-y-1.5">
                <div className="flex items-center gap-1.5">
                  {st === 'failed'
                    ? <XCircle className="h-3 w-3 text-danger-text shrink-0" />
                    : st === 'ran'
                      ? <CheckCircle2 className="h-3 w-3 text-success-text shrink-0" />
                      : <Zap className="h-3 w-3 text-warning-text shrink-0" />}
                  <span className={`text-xs font-medium ${tone}`}>
                    {st === 'ran'
                      ? step.write
                        ? t('affected', { count: step.rows })
                        : t('returned', { count: step.rows })
                      : step.restored
                        ? t('restored')
                        : t(`step.${st}`)}
                  </span>
                </div>
                {step.publicWrite && st === 'pending' && (
                  <p className="text-xs font-medium text-danger-text">
                    {t('publicWarning')}
                  </p>
                )}
                <pre className="text-xs text-muted-foreground font-mono whitespace-pre-wrap break-words bg-muted rounded p-1.5 leading-relaxed">
                  {/* A change waiting for approval is shown in full. */}
                  {st !== 'pending' && step.sql.length > 140 ? step.sql.slice(0, 140) + '…' : step.sql}
                </pre>
                {step.error && <p className="text-xs text-danger-text">{step.error}</p>}
                {st === 'ran' && step.preview && step.preview !== '[]' && <StepPreview preview={step.preview} />}
              </div>
            );
          })}
        </div>
      )}
      {awaiting && onApprove && onCancel && (
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
          <button
            type="button"
            disabled={busy || !!elsewhere}
            onClick={onApprove}
            className="inline-flex items-center gap-1 rounded bg-warning px-2.5 py-1 text-xs font-medium text-warning-foreground hover:bg-warning/90 disabled:opacity-50"
          >
            {t('run', { count: counts.pending })}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded border px-2.5 py-1 text-xs hover:bg-accent disabled:opacity-50"
          >
            {t('cancel')}
          </button>
          <span className="text-xs text-muted-foreground">
            {elsewhere ?? t('nothingChanged', { named: project?.name ? 'yes' : 'no', project: project?.name ?? '' })}
          </span>
        </div>
      )}
    </div>
  );
}

// ── Message bubble ─────────────────────────────────────────────────────────────
const MODES_KNOWN: AiMode[] = ['ask', 'plan', 'agent'];

const MODE_BADGE: Record<AiMode, string> = {
  ask: 'bg-info-subtle text-info-text',
  plan: 'bg-info-subtle text-info-text',
  agent: 'bg-warning-subtle text-warning-text',
};

function MessageBubble({
  message,
  canRunSQL,
  runningSQL,
  onRunSQL,
  onResend,
  agentBusy = false,
  onApproveAgent,
  onCancelAgent,
  onHandOff,
  projectId,
  openProjectId,
  autoCheckSql = false,
  onAskFix,
}: {
  message: Message;
  canRunSQL: boolean;
  runningSQL: string | null;
  onRunSQL: (sql: string) => void;
  onResend: (text: string) => Promise<void>;
  agentBusy?: boolean;
  onApproveAgent?: () => void;
  onCancelAgent?: () => void;
  /** A finished plan: hand it to Agent mode. */
  onHandOff?: () => void;
  /** Open project, when the message was written for it: its SQL blocks can be checked against its database. */
  projectId?: string;
  /** The project that is open, whichever the message was written for. */
  openProjectId?: string;
  /** Check this message's SQL blocks as soon as they show (the latest answer only). */
  autoCheckSql?: boolean;
  onAskFix?: (sql: string, error: string) => void;
}) {
  const t = useTranslations('assistant.message');
  const tBadge = useTranslations('assistant.badge');
  const tCode = useTranslations('assistant.code');
  const tProject = useTranslations('assistant.project');
  const elsewhere = otherProjectNotice(message.project, openProjectId, tProject);
  const isUser = message.role === 'user';
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const isLikelyLong = message.content.length > 120 || message.content.includes('\n');

  // Not sticky: a pinned prompt sat on top of the reply text while scrolling.
  if (isUser) {
    return (
      // A light turn on the right: the reply, not the prompt, is what the eye should land on.
      <div className={cn('ml-auto rounded-md rounded-tr-sm bg-selected px-3 py-2', editing ? 'w-full' : 'max-w-[85%]')}>
        {!editing ? (
          <>
            <p
              className={cn(
                'text-xs text-foreground leading-relaxed whitespace-pre-wrap break-words',
                isLikelyLong && !expanded && 'line-clamp-2',
              )}
              title={message.content}
            >
              {message.content}
            </p>
            {isLikelyLong && (
              <div className="mt-1.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="text-xs font-medium text-link hover:underline"
                >
                  {expanded ? t('showLess') : t('showFull')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(message.content);
                    setEditing(true);
                    setExpanded(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <Pencil className="h-3 w-3" />
                  {t('editResend')}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={4}
              className="w-full resize-y rounded-md border bg-background px-2 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary/40"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setDraft(message.content);
                }}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = draft.trim();
                  if (!next) return;
                  void onResend(next);
                  setEditing(false);
                }}
                className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                <Send className="h-3 w-3" />
                {t('sendAgain')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── Assistant message ────────────────────────────────────────────────────
  return (
    <div className="flex items-start gap-2">
      <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border bg-muted">
        <Bot className="h-3 w-3 text-foreground" />
      </div>

      <div className="flex-1 min-w-0 space-y-1.5 flex flex-col items-start">
        {message.mode && (
          <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${MODE_BADGE[message.mode]}`}>
            {MODES_KNOWN.includes(message.mode) ? tBadge(message.mode) : message.mode}
          </span>
        )}
        {message.agentSteps && message.agentSteps.length > 0 && (
          <AgentTrace
            steps={message.agentSteps}
            busy={agentBusy}
            onApprove={onApproveAgent}
            onCancel={onCancelAgent}
            project={message.project}
            elsewhere={elsewhere}
          />
        )}
        {!message.agentSteps?.length && /```sql/i.test(message.content) && elsewhere && (
          <p className="text-xs text-muted-foreground">{elsewhere}</p>
        )}
        {/* An empty streaming reply shows the "Preparing reply…" row instead. */}
        {!!message.content && (
          <AssistantBody
            message={message}
            canRunSQL={canRunSQL}
            runningSQL={runningSQL}
            onRunSQL={onRunSQL}
            projectId={projectId}
            autoCheckSql={autoCheckSql}
            onAskFix={onAskFix}
          />
        )}
        {onHandOff && <HandOffButton content={message.content} busy={agentBusy} onClick={onHandOff} />}
      </div>
    </div>
  );
}

/** Under a finished plan: run it in Agent mode (its own SQL, reads at once, changes after approval). */
function HandOffButton({ content, busy, onClick }: { content: string; busy: boolean; onClick: () => void }) {
  const t = useTranslations('assistant.handoff');
  const count = React.useMemo(() => planSqlStatements(content).length, [content]);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      title={count ? t('titleSql') : t('title')}
      className="inline-flex items-center gap-1 rounded-md border border-warning-border bg-warning-subtle px-2 py-1 text-xs font-medium text-warning-text hover:bg-warning-subtle disabled:opacity-50"
    >
      <Zap className="h-3 w-3" />
      {count ? t('button', { count: String(count) }) : t('buttonNoSql')}
    </button>
  );
}

/**
 * One bubble per reply: text, headings, lists, tables and code all render
 * inside it, in order. SQL fences keep the Check/Run/Ask-AI-to-fix block.
 * While the reply streams, code shows plain (no check, no Run) until it settles.
 */
function AssistantBody({
  message,
  canRunSQL,
  runningSQL,
  onRunSQL,
  projectId,
  autoCheckSql,
  onAskFix,
}: {
  message: Message;
  canRunSQL: boolean;
  runningSQL: string | null;
  onRunSQL: (sql: string) => void;
  projectId?: string;
  autoCheckSql: boolean;
  onAskFix?: (sql: string, error: string) => void;
}) {
  const t = useTranslations('assistant.code');
  const blocks = React.useMemo(() => parseMarkdown(message.content), [message.content]);
  const sqlList = React.useMemo(
    () => blocks.filter((b): b is Extract<Block, { t: 'code' }> => b.t === 'code' && b.lang === 'sql' && !!b.v.trim()).map((b) => b.v.trim()),
    [blocks],
  );
  const settled = !message.streaming;
  return (
    <div className="w-full min-w-0 rounded-md rounded-tl-sm bg-muted px-3 py-2 text-xs leading-relaxed text-foreground">
      <MarkdownView
        blocks={blocks}
        renderCode={(block, sqlIndex) => {
          const code = block.v.trim();
          if (block.lang === 'sql' && sqlIndex !== null && projectId && settled && block.closed) {
            const precedingSql = sqlList.slice(0, sqlIndex).join(';\n');
            return (
              <SqlBlock
                sql={code}
                projectId={projectId}
                precedingSql={precedingSql || undefined}
                autoCheck={autoCheckSql}
                canRun={canRunSQL}
                isRunning={runningSQL === code}
                onRun={() => onRunSQL(code)}
                onAskFix={onAskFix}
              />
            );
          }
          const isSql = block.lang === 'sql';
          const isRunning = runningSQL === code;
          return (
            <div className="w-full rounded-md border bg-subtle overflow-hidden text-xs">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/10">
                <span className="text-muted-foreground font-mono text-xs">
                  {isSql ? 'SQL' : block.lang || t('code')}
                </span>
                {settled && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(code, t('copied'))}
                      aria-label={isSql ? t('copySql') : t('copyCode')}
                      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-white hover:bg-white/10 transition-colors">
                      <Copy className="h-3 w-3" />
                      <span className="text-xs">{t('copy')}</span>
                    </button>
                    {isSql && canRunSQL && block.closed && (
                      <button onClick={() => onRunSQL(code)} disabled={isRunning}
                        className="flex items-center gap-1 rounded px-2 py-0.5 bg-primary/80 hover:bg-primary text-primary-foreground transition-colors disabled:opacity-60">
                        {isRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                        <span className="text-xs">{isRunning ? t('running') : t('run')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <pre className="p-3 overflow-x-auto text-muted-foreground font-mono leading-relaxed text-xs whitespace-pre-wrap break-words">
                {code}
              </pre>
            </div>
          );
        }}
      />
      {message.streaming && (
        <span aria-hidden className="mt-1 inline-block h-3 w-1.5 rounded-sm bg-foreground/50 align-middle" />
      )}
    </div>
  );
}

/** An agent step's returned rows (saved as JSON) shown as a small table. */
function StepPreview({ preview }: { preview: string }) {
  const table = React.useMemo(() => {
    try {
      const rows = JSON.parse(preview);
      if (!Array.isArray(rows) || !rows.length || typeof rows[0] !== 'object' || rows[0] === null) return null;
      const block = parseMarkdown(resultTableMarkdown(rows as Record<string, unknown>[], undefined, { maxRows: 10, maxCols: 8 }))[0];
      return block?.t === 'table' ? block : null;
    } catch {
      return null;
    }
  }, [preview]);
  if (!table) {
    return (
      <pre className="text-xs text-muted-foreground font-mono whitespace-pre-wrap break-words max-h-20 overflow-y-auto bg-muted/50 rounded p-1">
        {preview.length > 400 ? preview.slice(0, 400) + '…' : preview}
      </pre>
    );
  }
  return (
    <div className="max-h-40 overflow-y-auto">
      <MarkdownTable block={table} />
    </div>
  );
}

// ── SQL block with a pre-run check ──────────────────────────────────────────
type SqlCheckState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'done'; result: AiSqlValidation }
  | { state: 'failed' };

/** Results survive re-renders and reopening the panel; one check per block. */
const sqlCheckCache = new Map<string, AiSqlValidation>();

function SqlBlock({
  sql,
  projectId,
  precedingSql,
  autoCheck,
  canRun,
  isRunning,
  onRun,
  onAskFix,
}: {
  sql: string;
  projectId: string;
  precedingSql?: string;
  autoCheck: boolean;
  canRun: boolean;
  isRunning: boolean;
  onRun: () => void;
  onAskFix?: (sql: string, error: string) => void;
}) {
  const t = useTranslations('assistant.sqlCheck');
  const tCode = useTranslations('assistant.code');
  const key = `${projectId}\u0000${precedingSql ?? ''}\u0000${sql}`;
  const cached = sqlCheckCache.get(key);
  const [check, setCheck] = useState<SqlCheckState>(cached ? { state: 'done', result: cached } : { state: 'idle' });

  const runCheck = useCallback(async () => {
    setCheck({ state: 'checking' });
    try {
      const result = await api.ai.validateSql(projectId, sql, precedingSql);
      sqlCheckCache.set(key, result);
      setCheck({ state: 'done', result });
    } catch {
      setCheck({ state: 'failed' });
    }
  }, [key, projectId, sql, precedingSql]);

  useEffect(() => {
    if (autoCheck && check.state === 'idle') void runCheck();
  }, [autoCheck, check.state, runCheck]);

  const result = check.state === 'done' ? check.result : null;
  const invalid = result?.status === 'invalid';
  const serverTexts = useServerTexts(Boolean(result));
  // What is sent to the model stays the English of the API.
  const message = result ? serverTexts.text(result.message, result.messageCode) : undefined;

  return (
    <div
      className={cn(
        'w-full rounded-md border bg-subtle overflow-hidden text-xs',
        invalid && 'border-danger/60',
      )}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/10">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-muted-foreground font-mono text-xs">SQL</span>
          {check.state === 'checking' && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> {t('checking')}
            </span>
          )}
          {result?.status === 'valid' && (
            <span className="flex items-center gap-1 text-xs text-success-text" title={message}>
              <CheckCircle2 className="h-3 w-3" /> {t('valid')}
            </span>
          )}
          {invalid && (
            <span className="flex items-center gap-1 text-xs text-danger-text" title={message}>
              <XCircle className="h-3 w-3" /> {t('error')}
            </span>
          )}
          {result?.status === 'unchecked' && (
            <span className="text-xs text-muted-foreground" title={message}>{t('notChecked')}</span>
          )}
          {(check.state === 'idle' || check.state === 'failed') && (
            <button
              type="button"
              onClick={() => void runCheck()}
              className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-white hover:bg-white/10 transition-colors"
              title={t('checkTitle')}
            >
              {check.state === 'failed' ? t('retry') : t('check')}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void copyText(sql, tCode('copied'))}
            aria-label={tCode('copySql')}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-white hover:bg-white/10 transition-colors">
            <Copy className="h-3 w-3" />
            <span className="text-xs">{tCode('copy')}</span>
          </button>
          {canRun && (
            <button onClick={onRun} disabled={isRunning}
              title={invalid ? t('invalidTitle') : undefined}
              className={cn(
                'flex items-center gap-1 rounded px-2 py-0.5 transition-colors disabled:opacity-60',
                invalid
                  ? 'bg-subtle hover:bg-faint text-foreground'
                  : 'bg-primary/80 hover:bg-primary text-primary-foreground',
              )}>
              {isRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
              <span className="text-xs">{isRunning ? tCode('running') : tCode('run')}</span>
            </button>
          )}
        </div>
      </div>
      <pre className="p-3 overflow-x-auto text-muted-foreground font-mono leading-relaxed text-xs whitespace-pre-wrap break-words">
        {sql}
      </pre>
      {result && result.status !== 'valid' && (
        <div
          className={cn(
            'flex items-start justify-between gap-2 border-t px-3 py-1.5 text-xs',
            invalid ? 'border-danger/30 bg-danger-subtle text-danger-text' : 'border-white/10 text-muted-foreground',
          )}
        >
          <span className="min-w-0 break-words">{message}</span>
          {invalid && onAskFix && (
            <button
              type="button"
              onClick={() => onAskFix(sql, result.message)}
              className="shrink-0 rounded bg-danger/20 px-2 py-0.5 font-medium text-danger-text hover:bg-danger/30"
            >
              {t('askFix')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
