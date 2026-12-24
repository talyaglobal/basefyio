'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { markFeedbackSeen, readSeenSnapshot, useFeedbackUpdateCount } from '@/lib/feedback-updates';
import { feedbackIsNew, newCommentIds } from '@/lib/feedback-format';
import { api } from '@/lib/api';
import { useDashboard } from '@/lib/dashboard-context';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { PageHeader } from '@/components/ui/page-header';
import {
  Bug,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  Lightbulb,
  Loader2,
  MessageSquare,
  RefreshCw,
  XCircle,
  Trash2,
  MoreHorizontal,
  Pencil,
  Send,
  Paperclip,
  Image as ImageIcon,
  Video,
} from 'lucide-react';
import { subscribebasefyioRealtime, isRealtimePhase1Enabled } from '@/lib/basefyio-realtime';
import type { RealtimeEventEnvelope } from '@/lib/realtime-types';
import { formatBytes, formatDateTime } from '@/lib/format';
import { MarkdownView } from '@/components/markdown-view';
import { activityActionLabel, activityDetailLabel, currentPageUrl, feedbackAuthor, typeCountsNote } from '@/lib/feedback-format';
import { useTranslations } from 'next-intl';
import { feedbackErrorText } from '@/lib/feedback-error-text';
import { errorText } from '@/lib/i18n/error-text';
import { MAX_FEEDBACK_FILES, feedbackFileProblem, uploadFeedbackFiles } from '@/lib/feedback-media';
import { FormSelect } from '@/components/ui/form-select';
import { readPreference, savePreference } from '@/lib/preferences';

type FeedbackItem = Awaited<ReturnType<typeof api.feedback.listPage>>['items'][number];
type FeedbackCounts = Awaited<ReturnType<typeof api.feedback.listPage>>['counts'];

type FeedbackAttachment = { url: string; mimeType?: string; kind?: string };

function parseAttachments(raw: unknown): FeedbackAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (x): x is FeedbackAttachment =>
      !!x &&
      typeof x === 'object' &&
      typeof (x as FeedbackAttachment).url === 'string',
  );
}

const PAGE_SIZE = 25;
/** The server caps one page at 100 rows; a silent refresh reloads at most that many. */
const MAX_PAGE = 100;
const COLLAPSE_AFTER_CHARS = 700;
const STATUS_OPTIONS = ['OPEN', 'IN_PROGRESS', 'AWAITING_REPLY', 'DONE', 'CLOSED'] as const;
const FEEDBACK_STATUS_FILTER_KEY = 'basefyio_feedbacks_status_filter';
const FEEDBACK_TYPE_FILTER_KEY = 'basefyio_feedbacks_type_filter';

const STATUS_CONFIG: Record<(typeof STATUS_OPTIONS)[number], { color: string; icon: React.ReactNode }> = {
  OPEN: { color: 'bg-info-subtle text-info-text border-info-border', icon: <Circle className="h-3 w-3" /> },
  IN_PROGRESS: { color: 'bg-warning-subtle text-warning-text border-warning-border', icon: <Clock className="h-3 w-3" /> },
  AWAITING_REPLY: { color: 'bg-brand-subtle text-brand-text border-brand-border', icon: <MessageSquare className="h-3 w-3" /> },
  DONE: { color: 'bg-success-subtle text-success-text border-success-border', icon: <CheckCircle2 className="h-3 w-3" /> },
  CLOSED: { color: 'bg-muted text-muted-foreground border-border', icon: <XCircle className="h-3 w-3" /> },
};

const TYPE_ICONS: Record<string, React.ReactNode> = {
  BUG: <Bug className="h-3.5 w-3.5 text-danger-text" />,
  FEATURE: <Lightbulb className="h-3.5 w-3.5 text-info-text" />,
  GENERAL: <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />,
};
const MAX_COMMENT_FILES = MAX_FEEDBACK_FILES;

function FileThumb({ file }: { file: File }) {
  // One object URL per file; creating one per render fired hundreds of blob: requests.
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={file.name} className="h-full w-full object-cover" />;
}

export default function FeedbacksPage() {
  const tFile = useTranslations('feedbackComposer.file');
  const tComposer = useTranslations('feedbackComposer');
  const tErrors = useTranslations('errors');
  const t = useTranslations('feedbacks.page');
  const tFilter = useTranslations('feedbacks.filter');
  const tStatus = useTranslations('feedbacks.status');
  const tTypeCounts = useTranslations('feedbacks.typeCounts');
  const tCard = useTranslations('feedbacks.card');
  const tDeveloper = useTranslations('feedbacks.developerState');
  const tComment = useTranslations('feedbacks.comment');
  const tPreview = useTranslations('feedbacks.preview');
  const tHistory = useTranslations('feedbacks.history');
  const tActivity = useTranslations('feedbacks.activity');
  // `t` changes when the time zone becomes known and with the language: the loading callback reads it
  // from here, so it is not made again and does not load the list twice.
  const loadText = useRef({ t, tErrors });
  loadText.current = { t, tErrors };
  const { profile } = useDashboard();
  const [feedbacks, setFeedbacks] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string | null>('OPEN');
  const [filterType, setFilterType] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [commentByFeedback, setCommentByFeedback] = useState<Record<string, string>>({});
  const [commentFiles, setCommentFiles] = useState<Record<string, File[]>>({});
  const [commentLoadingId, setCommentLoadingId] = useState<string | null>(null);
  const [commentUpload, setCommentUpload] = useState<{ current: number; total: number } | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const [counts, setCounts] = useState<FeedbackCounts | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [expandedDescriptions, setExpandedDescriptions] = useState<Record<string, boolean>>({});
  const [replyToByFeedback, setReplyToByFeedback] = useState<Record<string, { id: string; email: string } | null>>({});
  const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null);
  const [savingComment, setSavingComment] = useState(false);
  const [preview, setPreview] = useState<{ url: string; isVideo: boolean; revokeOnClose?: boolean } | null>(null);
  const [selectedFilesOpenByFeedback, setSelectedFilesOpenByFeedback] = useState<Record<string, boolean>>({});
  const [historyFeedbackId, setHistoryFeedbackId] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<
    { id: string; user?: { email: string } | null; action: string; detail?: string | null; createdAt: string }[]
  >([]);

  const isRoot = profile?.role === 'ROOT';

  // The list is paged on the server (#378): the unpaged answer carried every report with
  // every comment and took ~4 s for a root account. Filters and search go to the server;
  // a newer request wins over an older one still in flight.
  const requestSeq = useRef(0);
  const loadedCount = useRef(0);
  const filtersRef = useRef({ filterStatus, filterType, search: debouncedSearch, showDeleted, isRoot });
  filtersRef.current = { filterStatus, filterType, search: debouncedSearch, showDeleted, isRoot };
  const unread = useFeedbackUpdateCount(isRoot);
  // What was seen before this visit; the visit marks items read after a moment, the highlights stay until you leave.
  const seenAtOpen = useRef<Record<string, string> | null | undefined>(undefined);
  if (seenAtOpen.current === undefined) seenAtOpen.current = readSeenSnapshot();
  loadedCount.current = feedbacks.length;

  const pageParams = () => {
    const f = filtersRef.current;
    return {
      status: f.filterStatus,
      type: f.filterType === 'ISSUE' || f.filterType === 'IDEA' ? (f.filterType as 'ISSUE' | 'IDEA') : null,
      q: f.search.trim() || undefined,
      deleted: f.showDeleted,
    };
  };

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    try {
      // A silent refresh (realtime event, comment edit) keeps what is already on screen.
      const limit = silent ? Math.min(Math.max(PAGE_SIZE, loadedCount.current), MAX_PAGE) : PAGE_SIZE;
      const data = await api.feedback.listPage({ limit, ...pageParams() });
      if (seq !== requestSeq.current) return;
      setFeedbacks(data.items);
      // The tab was opened: its items count as read after a moment, so the badge is seen first.
      window.setTimeout(() => markFeedbackSeen(data.items, filtersRef.current.isRoot), 2000);
      setNextCursor(data.nextCursor);
      setCounts(data.counts);
    } catch (err: any) {
      if (!silent && seq === requestSeq.current) toast.error(errorText(err, loadText.current.tErrors, { fallback: loadText.current.t('loadFailed') }));
    } finally {
      if (!silent && seq === requestSeq.current) setLoading(false);
    }
  }, []);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const data = await api.feedback.listPage({ limit: PAGE_SIZE, cursor: nextCursor, ...pageParams() });
      if (seq !== requestSeq.current) return;
      setFeedbacks((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...data.items.filter((x) => !seen.has(x.id))];
      });
      setNextCursor(data.nextCursor);
      setCounts(data.counts);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('loadMoreFailed') }));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // The list does not need the profile (#338): a slow or failed profile left this page
  // spinning. The profile only decides root-only controls, which appear when it arrives.
  useEffect(() => {
    load();
  }, [load, filterStatus, filterType, debouncedSearch, showDeleted]);

  useEffect(() => {
    if (!profile?.id) return;
    if (!isRealtimePhase1Enabled()) return;
    // No own-actor skip here: the same user's OTHER tabs receive their own
    // events too, and those tabs still need the refetch. Self-toast
    // suppression lives in notifications-context, not in data refresh.
    const unsubscribe = subscribebasefyioRealtime(`user:${profile.id}`, (event: RealtimeEventEnvelope) => {
      if (event.entityType === 'feedback' || event.entityType === 'feedback_comment') {
        void load({ silent: true });
      }
    });
    return () => unsubscribe?.();
  }, [profile?.id, load]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = readPreference(FEEDBACK_STATUS_FILTER_KEY);
    if (!saved || saved === 'ALL') {
      setFilterStatus('OPEN');
      return;
    }
    if (STATUS_OPTIONS.includes(saved as (typeof STATUS_OPTIONS)[number])) {
      setFilterStatus(saved);
      return;
    }
    setFilterStatus('OPEN');
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    savePreference(
      FEEDBACK_STATUS_FILTER_KEY,
      filterStatus ?? 'ALL',
    );
  }, [filterStatus]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = readPreference(FEEDBACK_TYPE_FILTER_KEY);
    if (saved === 'ISSUE' || saved === 'IDEA') {
      setFilterType(saved);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    savePreference(FEEDBACK_TYPE_FILTER_KEY, filterType ?? 'ALL');
  }, [filterType]);

  async function handleStatusChange(id: string, status: string) {
    setUpdatingId(id);
    try {
      await api.feedback.updateStatus(id, status);
      setFeedbacks((prev) =>
        prev.map((f) => (f.id === id ? { ...f, status } : f)),
      );
      toast.success(tCard('statusUpdated'));
      // The counters come from the server; refresh them quietly.
      void load({ silent: true });
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tCard('statusFailed') }));
    } finally {
      setUpdatingId(null);
    }
  }

  function appendCommentFiles(feedbackId: string, incoming: File[]) {
    if (!incoming.length) return 0;
    const next = [...(commentFiles[feedbackId] || [])];
    let added = 0;
    let skippedForLimit = false;
    for (const f of incoming) {
      const problem = feedbackFileProblem(f);
      if (problem) {
        toast.error(tFile(problem.key, { name: problem.name }));
        continue;
      }
      if (next.length >= MAX_COMMENT_FILES) {
        skippedForLimit = true;
        continue;
      }
      next.push(f);
      added += 1;
    }
    if (skippedForLimit) toast.message(tFile('skipped', { max: MAX_COMMENT_FILES }));
    setCommentFiles((prev) => ({ ...prev, [feedbackId]: next }));
    return added;
  }

  function handleCommentPaste(feedbackId: string, e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items || []);
    const pastedFiles = items
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f);
    if (!pastedFiles.length) return;
    const added = appendCommentFiles(feedbackId, pastedFiles);
    if (added > 0) {
      toast.success(tFile('pasted', { count: added }));
      e.preventDefault();
    }
  }

  function removeCommentFile(feedbackId: string, fileIndex: number) {
    setCommentFiles((prev) => {
      const current = prev[feedbackId] || [];
      return {
        ...prev,
        [feedbackId]: current.filter((_, idx) => idx !== fileIndex),
      };
    });
  }

  function openPreview(url: string, isVideo: boolean, revokeOnClose = false) {
    setPreview({ url, isVideo, revokeOnClose });
  }

  function openLocalFilePreview(file: File) {
    const objectUrl = URL.createObjectURL(file);
    openPreview(objectUrl, file.type.startsWith('video/'), true);
  }

  function closePreview() {
    setPreview((prev) => {
      if (prev?.revokeOnClose) {
        URL.revokeObjectURL(prev.url);
      }
      return null;
    });
  }

  async function openHistory(feedbackId: string) {
    setHistoryFeedbackId(feedbackId);
    setHistoryLoading(true);
    try {
      const items = await api.feedback.history(feedbackId);
      setHistoryItems(items);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tHistory('loadFailed') }));
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  }

  // Search and filters run on the server; the status and type checks here only drop a row
  // whose status was just changed on this page, until the next refresh.
  const matchesType = (f: FeedbackItem) =>
    !filterType || (filterType === 'IDEA' ? f.type === 'FEATURE' : f.type !== 'FEATURE');
  // Cards with the gold frame (new or changed since the reader last looked) go first; the
  // sort is stable, so the rest keeps the server order. Uses the snapshot taken at page open,
  // so a card does not jump while it is being read.
  const isNewCard = (f: FeedbackItem) =>
    feedbackIsNew(f, Array.isArray(f.comments) ? f.comments : [], profile?.id ?? '', isRoot, seenAtOpen.current ?? null);
  const visible = feedbacks
    .filter((f) => (showDeleted || !f.deletedAt) && (!filterStatus || f.status === filterStatus) && matchesType(f))
    .map((f) => ({ f, n: isNewCard(f) }))
    .sort((a, b) => Number(b.n) - Number(a.n))
    .map((x) => x.f);

  // Counters come from the server and follow the search and the other filter, so the
  // buttons match what a click will show.
  const unreadChip = (n: number) =>
    n > 0 ? (
      <span className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-danger px-1 text-caption font-semibold leading-none text-danger-foreground" title={tFilter('unread', { count: n })}>
        {n}
      </span>
    ) : null;
  const statusCounts = counts?.status ?? {};
  const issueCount = counts?.issue ?? 0;
  const ideaCount = counts?.idea ?? 0;
  const deletedCount = counts?.deleted ?? 0;
  const totalCount = counts?.total ?? 0;
  const matchingCount = filterStatus
    ? statusCounts[filterStatus] || 0
    : Object.values(statusCounts).reduce((a, b) => a + b, 0);
  const remaining = showDeleted ? null : Math.max(matchingCount - feedbacks.filter((f) => !f.deletedAt).length, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={isRoot
          ? t('totalRoot', { count: totalCount })
          : t('totalOwn', { count: totalCount })}
        actions={
          <Button variant="outline" size="sm" onClick={() => load()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('refresh')}
          </Button>
        }
      />

      <div className="flex flex-wrap gap-2" data-tour="feedbacks-status-filter">
        <button
          onClick={() => setFilterStatus(null)}
          aria-pressed={!filterStatus}
          className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
            !filterStatus ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
          }`}
        >
          {tFilter('all', { count: Object.values(statusCounts).reduce((a, b) => a + b, 0) })}
        </button>
        {STATUS_OPTIONS.map((s) => {
          const cfg = STATUS_CONFIG[s];
          return (
            <button
              key={s}
              onClick={() => setFilterStatus(filterStatus === s ? null : s)}
              aria-pressed={filterStatus === s}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                filterStatus === s ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
              }`}
            >
              {cfg.icon}
              {tStatus(s)} ({statusCounts[s] || 0}){unreadChip(unread.byStatus[s] ?? 0)}
            </button>
          );
        })}
      </div>

      {isRoot && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setFilterType(null)}
            aria-pressed={!filterType}
            className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
              !filterType ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
            }`}
          >
            {tFilter('allTypes')}
          </button>
          <button
            onClick={() => setFilterType(filterType === 'ISSUE' ? null : 'ISSUE')}
            aria-pressed={filterType === 'ISSUE'}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
              filterType === 'ISSUE' ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
            }`}
          >
            <Bug className="h-3 w-3 text-danger-text" />
            {tFilter('issues', { count: issueCount })}
          </button>
          <button
            onClick={() => setFilterType(filterType === 'IDEA' ? null : 'IDEA')}
            aria-pressed={filterType === 'IDEA'}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
              filterType === 'IDEA' ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
            }`}
          >
            <Lightbulb className="h-3 w-3 text-info-text" />
            {tFilter('ideas', { count: ideaCount })}
          </button>
          {deletedCount > 0 && (
            <button
              onClick={() => setShowDeleted(!showDeleted)}
              aria-pressed={showDeleted}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                showDeleted ? 'border-primary bg-selected text-primary' : 'hover:bg-accent'
              }`}
            >
              {showDeleted ? tFilter('hideDeleted', { count: deletedCount }) : tFilter('showDeleted', { count: deletedCount })}
            </button>
          )}
          <span className="text-xs text-muted-foreground">{typeCountsNote(filterStatus, tTypeCounts)}</span>
        </div>
      )}

      <div className="max-w-md" data-tour="feedbacks-search">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('search')}
        />
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-lg border bg-card p-12 text-center text-muted-foreground" data-tour="feedbacks-list">
          {t('empty')}
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((fb, fbIndex) => {
            const typeIcon = TYPE_ICONS[fb.type] || TYPE_ICONS.GENERAL;
            const status = fb.status in STATUS_CONFIG ? (fb.status as keyof typeof STATUS_CONFIG) : 'OPEN';
            const statusCfg = STATUS_CONFIG[status];
            const attachments = parseAttachments(fb.attachments);
            const comments = Array.isArray(fb.comments) ? fb.comments : [];
            const isOwner = profile?.id === fb.userId;
            const isDeleted = !!fb.deletedAt;
            const canManage = (isRoot || isOwner) && !isDeleted;
            const canComment = (isRoot || isOwner) && !isDeleted;
            const newIds = newCommentIds(fb, comments, profile?.id ?? '', isRoot, seenAtOpen.current ?? null);
            const statusChanged = !!profile?.id && !isRoot && fb.userId === profile.id && !!seenAtOpen.current?.[fb.id] && seenAtOpen.current[fb.id].split('|')[0] !== fb.status;
            const cardIsNew = feedbackIsNew(fb, comments, profile?.id ?? '', isRoot, seenAtOpen.current ?? null);
            const rootComments = comments.filter((c) => !c.parentCommentId);
            const commentById = comments.reduce<Record<string, (typeof comments)[number]>>((acc, c) => {
              acc[c.id] = c;
              return acc;
            }, {});
            const repliesByParent = comments.reduce<Record<string, typeof comments>>((acc, c) => {
              if (!c.parentCommentId) return acc;
              if (!acc[c.parentCommentId]) acc[c.parentCommentId] = [];
              acc[c.parentCommentId].push(c);
              return acc;
            }, {});
            const renderCommentNode = (node: (typeof comments)[number], depth: number) => {
              const nodeAttachments = parseAttachments(node.attachments);
              const nodeReplies = (repliesByParent[node.id] || []).sort(
                (a, b) =>
                  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
              );
              const indentClass =
                depth === 0 ? '' : 'mt-2 border-l pl-3';
              return (
                <div key={node.id} className={indentClass}>
                  <div className={`space-y-1 rounded border bg-background p-2 ${newIds.has(node.id) ? 'border-warning ring-2 ring-warning/50 bg-warning-subtle' : ''}`} data-new-comment={newIds.has(node.id) ? 'true' : undefined}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span>
                        <strong>{node.user?.email ?? node.userId}</strong> · {formatDateTime(node.createdAt)}
                        {node.editedAt && <span className="text-muted-foreground"> · {tComment('edited')}</span>}
                      </span>
                      <span className="flex items-center">
                        {canComment && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            aria-label={tComment('replyLabel', { author: node.user?.email ?? node.userId })}
                            onClick={() => {
                              setReplyToByFeedback((prev) => ({
                                ...prev,
                                [fb.id]: { id: node.id, email: node.user?.email ?? node.userId },
                              }));
                              setTimeout(() => {
                                const el = document.getElementById(`comment-text-${fb.id}`);
                                el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                                el?.focus();
                              }, 0);
                            }}
                          >
                            {tComment('reply')}
                          </Button>
                        )}
                        {!isDeleted && profile?.id === node.userId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            aria-label={tComment('editLabel', { author: node.user?.email ?? node.userId })}
                            onClick={() => setEditingComment({ id: node.id, text: node.comment })}
                          >
                            {tComment('edit')}
                          </Button>
                        )}
                        {!isDeleted && (isRoot || profile?.id === node.userId) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs text-destructive hover:text-destructive"
                            aria-label={tComment('deleteLabel', { author: node.user?.email ?? node.userId })}
                            onClick={async () => {
                              if (!(await confirmDialog({ title: tComment('deleteTitle'), description: tComment('deleteDescription'), destructive: true }))) {
                                return;
                              }
                              try {
                                await api.feedback.removeComment(fb.id, node.id);
                                toast.success(tComment('deleted'));
                                void load({ silent: true });
                              } catch (err: any) {
                                toast.error(errorText(err, tErrors, { fallback: tComment('deleteFailed') }));
                              }
                            }}
                          >
                            {tComment('delete')}
                          </Button>
                        )}
                      </span>
                    </div>
                    {node.parentCommentId && commentById[node.parentCommentId] && (
                      <p className="text-xs text-muted-foreground">
                        {tComment.rich('replyTo', {
                          author: commentById[node.parentCommentId].user?.email ?? commentById[node.parentCommentId].userId,
                          strong: (words) => <strong>{words}</strong>,
                        })}
                      </p>
                    )}
                    {editingComment?.id === node.id ? (
                      <div className="space-y-2">
                        <Textarea
                          value={editingComment.text}
                          onChange={(e) => setEditingComment({ id: node.id, text: e.target.value })}
                          className="min-h-[60px] text-sm"
                          autoFocus
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className="h-7"
                            disabled={savingComment || !editingComment.text.trim()}
                            onClick={async () => {
                              setSavingComment(true);
                              try {
                                await api.feedback.updateComment(fb.id, node.id, editingComment.text.trim());
                                setEditingComment(null);
                                toast.success(tComment('updated'));
                                void load({ silent: true });
                              } catch (err: any) {
                                toast.error(errorText(err, tErrors, { fallback: tComment('updateFailed') }));
                              } finally {
                                setSavingComment(false);
                              }
                            }}
                          >
                            {savingComment ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                            {tComment('save')}
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditingComment(null)}>
                            {tComment('cancel')}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap break-words text-sm">{node.comment}</p>
                    )}
                    {nodeAttachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {nodeAttachments.map((a, i) =>
                          a.kind === 'video' || a.mimeType?.startsWith('video/') ? (
                            <video
                              key={`${node.id}-v-${i}`}
                              src={a.url}
                              controls
                              onClick={() => openPreview(a.url, true)}
                              className="max-h-32 cursor-zoom-in rounded-md border"
                            />
                          ) : (
                            <button
                              key={`${node.id}-i-${i}`}
                              type="button"
                              aria-label={tCard('imagePreview')}
                              onClick={() => openPreview(a.url, false)}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={a.url}
                                alt=""
                                className="max-h-32 cursor-zoom-in rounded-md border object-cover"
                              />
                            </button>
                          ),
                        )}
                      </div>
                    )}
                  </div>
                  {nodeReplies.length > 0 && (
                    <div className="space-y-2">
                      {nodeReplies.map((reply) => renderCommentNode(reply, depth + 1))}
                    </div>
                  )}
                </div>
              );
            };

            return (
              <div
                key={fb.id}
                id={`feedback-${fb.id}`}
                data-tour={fbIndex === 0 ? 'feedbacks-list' : undefined}
                className={`rounded-lg border bg-card p-4 transition-colors hover:bg-accent/30 ${cardIsNew ? "border-warning ring-2 ring-warning/50" : ""}`}
                data-new-feedback={cardIsNew ? "true" : undefined}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-3">
                    <div className="flex items-center gap-2">
                      {typeIcon}
                      <Badge
                        variant="outline"
                        className={`${statusCfg.color} flex items-center gap-1 border text-xs ${statusChanged ? "ring-2 ring-warning/60" : ""}`}
                      >
                        {statusCfg.icon}
                        {tStatus(status)}
                      </Badge>
                      {isDeleted && (
                        <Badge variant="outline" className="border-danger-border bg-danger-subtle text-danger-text text-xs">
                          {tCard('deleted')}
                        </Badge>
                      )}
                    </div>

                    {editingId === fb.id ? (
                      <div className="space-y-2">
                        <Input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder={tCard('title')}
                        />
                        <Textarea
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          rows={3}
                          placeholder={tCard('description')}
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            disabled={!editTitle.trim() || (!!fb.description && !editDescription.trim())}
                            onClick={async () => {
                              try {
                                const updated = await api.feedback.update(fb.id, {
                                  title: editTitle.trim(),
                                  description: editDescription.trim(),
                                });
                                setFeedbacks((prev) =>
                                  prev.map((x) =>
                                    x.id === fb.id ? { ...x, title: updated.title, description: updated.description } : x,
                                  ),
                                );
                                setEditingId(null);
                                toast.success(tCard('updated'));
                              } catch (err: any) {
                                toast.error(errorText(err, tErrors, { fallback: tCard('updateFailed') }));
                              }
                            }}
                          >
                            {tCard('save')}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setEditingId(null)}>
                            {tCard('cancel')}
                          </Button>
                        </div>
                      </div>
                    ) : fb.description && (
                      <div className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                        <div
                          className={
                            fb.description.length > COLLAPSE_AFTER_CHARS && !expandedDescriptions[fb.id]
                              ? 'max-h-48 overflow-hidden'
                              : ''
                          }
                        >
                          <MarkdownView md={fb.description} />
                        </div>
                        {fb.description.length > COLLAPSE_AFTER_CHARS && (
                          <button
                            type="button"
                            className="mt-1 text-xs font-medium text-link hover:underline"
                            onClick={() =>
                              setExpandedDescriptions((prev) => ({ ...prev, [fb.id]: !prev[fb.id] }))
                            }
                          >
                            {expandedDescriptions[fb.id] ? tCard('showLess') : tCard('showMore')}
                          </button>
                        )}
                      </div>
                    )}

                    {attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {attachments.map((a, i) =>
                          a.kind === 'video' || a.mimeType?.startsWith('video/') ? (
                            <video
                              key={`${fb.id}-v-${i}`}
                              src={a.url}
                              controls
                              onClick={() => openPreview(a.url, true)}
                              className="max-h-40 max-w-full cursor-zoom-in rounded-md border bg-black/5"
                            />
                          ) : (
                            <button
                              type="button"
                              key={`${fb.id}-i-${i}`}
                              aria-label={tCard('imagePreview')}
                              onClick={() => openPreview(a.url, false)}
                              className="block"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element -- MinIO public URLs */}
                              <img
                                src={a.url}
                                alt=""
                                className="max-h-40 max-w-[200px] cursor-zoom-in rounded-md border object-cover"
                              />
                            </button>
                          ),
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      {feedbackAuthor(fb) && (
                        <>
                          <span>
                            <strong>{feedbackAuthor(fb)}</strong>
                          </span>
                          <span>·</span>
                        </>
                      )}
                      <span>{formatDateTime(fb.createdAt)}</span>
                      {isRoot && fb.appVersion && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-xs">{fb.appVersion}</span>
                        </>
                      )}
                      <span>·</span>
                      <a
                        href={currentPageUrl(fb.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 hover:text-primary"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {tCard('page')}
                      </a>
                    </div>
                    <button
                      type="button"
                      onClick={() => openHistory(fb.id)}
                      aria-label={tCard('history', { title: fb.title })}
                      className="w-full rounded-md border bg-muted/30 px-3 py-2 text-left text-xs hover:bg-muted/50"
                      data-tour={fbIndex === 0 ? 'feedbacks-dev-action' : undefined}
                    >
                      <span className="font-medium text-foreground">{tCard('developerAction')}</span>{' '}
                      {isDeleted
                        ? tDeveloper('deleted')
                        : tDeveloper(
                            fb.status === 'OPEN' || fb.status === 'IN_PROGRESS' || fb.status === 'AWAITING_REPLY' || fb.status === 'DONE'
                              ? fb.status
                              : 'CLOSED',
                          )}
                    </button>

                    {comments.length > 0 && (
                      <div className="space-y-2 rounded-md border bg-muted/30 p-3">
                        <p className="text-xs font-medium text-muted-foreground">{tComment('heading')}</p>
                        {rootComments
                          .sort(
                            (a, b) =>
                              new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
                          )
                          .map((c) => renderCommentNode(c, 0))}
                      </div>
                    )}

                    {canComment && (
                      <div className="space-y-2 rounded-md border p-3" data-tour={fbIndex === 0 ? 'feedbacks-comment' : undefined}>
                        {replyToByFeedback[fb.id] && (
                          <div className="flex items-center justify-between rounded-md border bg-muted/30 px-2 py-1 text-xs">
                            <span>
                              {tComment.rich('replyingTo', {
                                author: replyToByFeedback[fb.id]?.email ?? '',
                                strong: (words) => <strong>{words}</strong>,
                              })}
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-xs"
                              onClick={() =>
                                setReplyToByFeedback((prev) => ({
                                  ...prev,
                                  [fb.id]: null,
                                }))
                              }
                            >
                              {tComment('cancel')}
                            </Button>
                          </div>
                        )}
                        <Textarea
                          id={`comment-text-${fb.id}`}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                              e.preventDefault();
                              document.getElementById(`comment-submit-${fb.id}`)?.click();
                            }
                          }}
                          value={commentByFeedback[fb.id] || ''}
                          onChange={(e) =>
                            setCommentByFeedback((prev) => ({ ...prev, [fb.id]: e.target.value }))
                          }
                          onPaste={(e) => handleCommentPaste(fb.id, e)}
                          rows={2}
                          placeholder={tComment('placeholder')}
                        />
                        <div className="flex items-center gap-2">
                          <input
                            id={`comment-files-${fb.id}`}
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                            multiple
                            className="hidden"
                            onChange={(e) => {
                              const list = Array.from(e.target.files || []);
                              appendCommentFiles(fb.id, list);
                              e.currentTarget.value = '';
                            }}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => document.getElementById(`comment-files-${fb.id}`)?.click()}
                          >
                            <Paperclip className="mr-1 h-3.5 w-3.5" />
                            {tComment('addMedia')}
                          </Button>
                          <Button
                            id={`comment-submit-${fb.id}`}
                            size="sm"
                            disabled={commentLoadingId === fb.id || !(commentByFeedback[fb.id] || '').trim()}
                            onClick={async () => {
                              setCommentLoadingId(fb.id);
                              try {
                                const files = commentFiles[fb.id] || [];
                                const attachments = await uploadFeedbackFiles(files, api.feedback.uploadAttachment, (done, total) =>
                                  setCommentUpload({ current: done + 1, total }),
                                );
                                const comment = await api.feedback.addComment(fb.id, {
                                  comment: (commentByFeedback[fb.id] || '').trim(),
                                  attachments: attachments.length ? attachments : undefined,
                                  parentCommentId: replyToByFeedback[fb.id]?.id || undefined,
                                });
                                setFeedbacks((prev) =>
                                  prev.map((x) =>
                                    x.id === fb.id
                                      ? { ...x, comments: [...(Array.isArray(x.comments) ? x.comments : []), comment] }
                                      : x,
                                  ),
                                );
                                setCommentByFeedback((prev) => ({ ...prev, [fb.id]: '' }));
                                setCommentFiles((prev) => ({ ...prev, [fb.id]: [] }));
                                setSelectedFilesOpenByFeedback((prev) => ({ ...prev, [fb.id]: false }));
                                setReplyToByFeedback((prev) => ({ ...prev, [fb.id]: null }));
                                toast.success(tComment('added'));
                              } catch (err: any) {
                                toast.error(feedbackErrorText(err, tFile, tErrors, tComment('addFailed')));
                              } finally {
                                setCommentLoadingId(null);
                                setCommentUpload(null);
                              }
                            }}
                          >
                            <Send className="mr-1 h-3.5 w-3.5" />
                            {commentLoadingId === fb.id && commentUpload ? tComposer('uploading', commentUpload) : tComment('submit')}
                          </Button>
                          {(commentFiles[fb.id]?.length || 0) > 0 && (
                            <button
                              type="button"
                              className="text-xs text-link underline-offset-2 hover:underline"
                              aria-expanded={!!selectedFilesOpenByFeedback[fb.id]}
                              onClick={() =>
                                setSelectedFilesOpenByFeedback((prev) => ({
                                  ...prev,
                                  [fb.id]: !prev[fb.id],
                                }))
                              }
                            >
                              {tComment('filesSelected', { count: (commentFiles[fb.id] || []).length })}
                            </button>
                          )}
                        </div>
                        {selectedFilesOpenByFeedback[fb.id] && (commentFiles[fb.id] || []).length > 0 && (
                          <div className="space-y-1 rounded-md border bg-muted/20 p-2">
                            {(commentFiles[fb.id] || []).map((file, index) => (
                              <div
                                key={`${fb.id}-${file.name}-${index}`}
                                className="flex items-center gap-2 rounded bg-background px-2 py-1.5 text-xs"
                              >
                                <button
                                  type="button"
                                  className="h-8 w-8 shrink-0 overflow-hidden rounded border bg-muted/30"
                                  onClick={() => openLocalFilePreview(file)}
                                  title={tComment('previewFile')}
                                  aria-label={tComment('previewNamed', { name: file.name })}
                                >
                                  {file.type.startsWith('video/') ? (
                                    <div className="flex h-full w-full items-center justify-center">
                                      <Video className="h-4 w-4 text-muted-foreground" />
                                    </div>
                                  ) : (
                                    <FileThumb file={file} />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                                  onClick={() => openLocalFilePreview(file)}
                                  title={file.name}
                                >
                                  {file.name}
                                </button>
                                <span className="shrink-0 text-muted-foreground">
                                  {formatBytes(file.size)}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-xs text-destructive hover:text-destructive"
                                  aria-label={tComment('removeFile', { name: file.name })}
                                  onClick={() => removeCommentFile(fb.id, index)}
                                >
                                  {tComment('remove')}
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex-shrink-0">
                    <div className="flex flex-col gap-2">
                      {isRoot ? (
                        <FormSelect aria-label={tCard('statusLabel', { title: fb.title })}
                          value={fb.status}
                          onChange={(e) => handleStatusChange(fb.id, e.target.value)}
                          disabled={updatingId === fb.id || isDeleted}
                          className="text-xs font-medium"
>
                          {STATUS_OPTIONS.map((s) => (
                            <option key={s} value={s}>
                              {tStatus(s)}
                            </option>
                          ))}
                        </FormSelect>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={updatingId === fb.id || fb.status === 'CLOSED' || !isOwner || isDeleted}
                          data-tour={fbIndex === 0 ? 'feedbacks-mark-done' : undefined}
                          onClick={() =>
                            handleStatusChange(
                              fb.id,
                              fb.status === 'DONE' ? 'CLOSED' : 'DONE',
                            )
                          }
                        >
                          {fb.status === 'DONE' ? tCard('close') : tCard('markDone')}
                        </Button>
                      )}
                      {canManage && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditingId(fb.id);
                              setEditTitle(fb.title);
                              setEditDescription(fb.description || '');
                            }}
                          >
                            <Pencil className="mr-1 h-3.5 w-3.5" />
                            {tCard('edit')}
                          </Button>
                          {/* Delete lives in the more menu, never as a red filled button on every item. */}
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild>
                              <Button size="sm" variant="outline" aria-label={tCard('moreFor', { title: fb.title })} title={tCard('more')}>
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                className="text-danger-text focus:text-danger-text"
                                onSelect={async () => {
                                  if (!(await confirmDialog({ title: tCard('deleteTitle'), description: tCard('deleteDescription'), destructive: true }))) {
                                    return;
                                  }
                                  try {
                                    await api.feedback.remove(fb.id);
                                    setFeedbacks((prev) => prev.filter((x) => x.id !== fb.id));
                                    toast.success(tCard('deletedToast'));
                                  } catch (err: any) {
                                    toast.error(errorText(err, tErrors, { fallback: tCard('deleteFailed') }));
                                  }
                                }}
                              >
                                <Trash2 className="mr-2 h-3.5 w-3.5" />
                                {tCard('delete')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {remaining ? t('showMoreRemaining', { count: remaining }) : t('showMore')}
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={!!preview} onOpenChange={(open) => !open && closePreview()}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] w-[95vw] max-w-5xl p-2 sm:p-3">
          <DialogTitle className="sr-only">{tPreview('title')}</DialogTitle>
          {preview?.isVideo ? (
            <video
              src={preview.url}
              controls
              autoPlay
              className="mx-auto max-h-[82vh] w-full rounded-md bg-black"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview?.url}
              alt={tPreview('title')}
              className="mx-auto max-h-[82vh] w-auto max-w-full rounded-md object-contain"
            />
          )}
          {preview && !preview.revokeOnClose && (
            <div className="flex justify-center gap-4 text-xs">
              <a href={preview.url} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                {tPreview('openTab')}
              </a>
              <a href={preview.url} download className="text-link hover:underline">
                {tPreview('download')}
              </a>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!historyFeedbackId} onOpenChange={(open) => !open && setHistoryFeedbackId(null)}>
        <DialogContent aria-describedby={undefined} className="max-h-[85vh] w-[95vw] max-w-2xl">
          <DialogTitle>{tHistory('title')}</DialogTitle>
          {historyLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : historyItems.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">{tHistory('empty')}</div>
          ) : (
            <div className="max-h-[65vh] space-y-2 overflow-y-auto pr-1">
              {historyItems.map((item) => (
                <div key={item.id} className="rounded-md border bg-muted/20 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold">{item.user?.email ?? tHistory('unknown')}</span>
                    <span className="text-muted-foreground">·</span>
                    <span className="text-muted-foreground">{formatDateTime(item.createdAt)}</span>
                  </div>
                  <p className="mt-1 text-sm font-medium">{activityActionLabel(item.action, tActivity)}</p>
                  {item.detail && <p className="text-xs text-muted-foreground">{activityDetailLabel(item.detail, tActivity)}</p>}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
