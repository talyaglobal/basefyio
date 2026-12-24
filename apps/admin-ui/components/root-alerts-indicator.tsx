'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as Popover from '@radix-ui/react-popover';
import { Check, CheckCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { RootAlert, RootAlertList } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { RootAlertDetailsDialog } from '@/components/root-alert-details-dialog';
import {
  ROOT_ALERTS_CHANGED_EVENT,
  alertText,
  badgeCount,
  highestSeverity,
  notifyRootAlertsChanged,
  severityBadgeClass,
  shouldPoll,
} from '@/lib/root-alerts';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** How many open alerts the popover lists; the full list is on the admin page. */
const PREVIEW = 5;
/** How often the poll checks whether a fetch is due (the fetch itself runs every 60 s at most). */
const CHECK_MS = 15_000;
const FULL_PANEL_HREF = '/dashboard/admin?tab=rootAlerts';

/**
 * ROOT alert badge for the dashboard shell: the number of open (not done) alerts in the colour of
 * the most serious one, and a popover with the newest to read or mark done. Render it for ROOT
 * users only. A failed request keeps the last answer (or nothing) and never shows an error.
 */
export function RootAlertsIndicator() {
  const t = useTranslations('consoleAlerts.indicator');
  const tAlerts = useTranslations('consoleAlerts');
  const tErrors = useTranslations('errors');
  const pathname = usePathname();
  const [data, setData] = useState<RootAlertList | null>(null);
  const [open, setOpen] = useState(false);
  const serverTexts = useServerTexts(open);
  const [busyId, setBusyId] = useState<string | null>(null);
  // The alert whose details are open; the popover stays open under the dialog so focus can return to its row.
  const [detail, setDetail] = useState<RootAlert | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const lastFetchedAt = useRef<number | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    lastFetchedAt.current = Date.now();
    try {
      const res = await api.observability.listRootAlertsByStatus('open', PREVIEW);
      // An API from before "done" existed answers with a plain array: show nothing then.
      if (res && Array.isArray(res.items) && res.counts) setData(res);
    } catch {
      // Silent: the badge is a hint, a failing API must never disturb the page.
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    const tick = () => {
      if (shouldPoll({ visibility: document.visibilityState, lastFetchedAt: lastFetchedAt.current, now: Date.now() })) {
        void load();
      }
    };
    const refresh = () => void load();
    tick();
    const timer = window.setInterval(tick, CHECK_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener(ROOT_ALERTS_CHANGED_EVENT, refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener(ROOT_ALERTS_CHANGED_EVENT, refresh);
    };
  }, [load]);

  async function act(id: string, action: 'read' | 'done') {
    setBusyId(id);
    try {
      if (action === 'read') await api.observability.markRootAlertRead(id);
      else await api.observability.resolveRootAlert(id);
      notifyRootAlertsChanged();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tAlerts(`failed.${action}`) }));
    } finally {
      setBusyId(null);
    }
  }

  if (!data) return null;

  const openCount = data.counts.open;
  const top = highestSeverity(data.counts.openBySeverity);
  const label = badgeCount(openCount);
  const onAdminPage = pathname === '/dashboard/admin';

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        // Clicks and focus inside the details dialog are "outside" the popover: keep it open then.
        if (!next && detailOpen) return;
        setOpen(next);
        if (next) void load();
      }}
    >
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            'relative h-9 w-9 shrink-0 hover:text-foreground max-md:h-11 max-md:w-11',
            openCount > 0 && (top === 'CRITICAL' ? 'text-danger-text' : 'text-warning-text'),
            openCount === 0 && 'text-muted-foreground',
          )}
          aria-label={openCount > 0 ? t('open', { count: openCount }) : t('noneOpen')}
          title={t('title')}
        >
          <ShieldAlert className="h-4 w-4" />
          {label && (
            <span
              className={cn(
                'absolute -right-0.5 -top-0.5 min-w-[18px] rounded-xs px-1 text-center text-xs font-semibold',
                severityBadgeClass(top),
              )}
            >
              {label}
            </span>
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 w-[380px] max-w-[calc(100vw-16px)] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-float outline-none animate-in fade-in-0 zoom-in-95"
        >
          <div className="flex items-center justify-between border-b px-3 py-2">
            <span className="text-sm font-medium">{t('title')}</span>
            <span className="text-xs text-muted-foreground">
              {t('counts', { open: openCount, unread: data.counts.unread })}
            </span>
          </div>
          {data.items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t('none')}</p>
          ) : (
            <ul className="max-h-[360px] divide-y overflow-y-auto">
              {data.items.map((a) => (
                <li key={a.id} className="px-1 py-1">
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto w-full flex-col items-stretch justify-start gap-0 whitespace-normal px-2 py-1.5 text-left font-normal"
                    aria-haspopup="dialog"
                    onClick={() => {
                      setDetail(a);
                      setDetailOpen(true);
                    }}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className={cn('min-w-0 text-sm', a.isRead ? 'text-muted-foreground' : 'font-medium')}>
                        {!a.isRead && <span className="sr-only">{t('unread')} </span>}
                        {alertText(a, serverTexts).title}
                      </span>
                      <span className={cn('shrink-0 rounded-xs px-1.5 py-0.5 text-xs', severityBadgeClass(a.severity))}>
                        {a.severity}
                      </span>
                    </span>
                    <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">{alertText(a, serverTexts).message}</span>
                  </Button>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1">
                    <span className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</span>
                    <div className="flex items-center gap-1">
                      {!a.isRead && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={busyId === a.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void act(a.id, 'read');
                          }}
                        >
                          {tAlerts('markRead')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyId === a.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void act(a.id, 'done');
                        }}
                      >
                        <Check className="mr-1" aria-hidden />
                        {tAlerts('markDone')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between border-t px-3 py-2">
            <span className="text-xs text-muted-foreground">
              {openCount > data.items.length ? t('showing', { shown: data.items.length, total: openCount }) : ''}
            </span>
            {onAdminPage ? (
              // The admin page reads ?tab= only when it mounts: a full load switches the tab.
              <a href={FULL_PANEL_HREF} className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline">
                <CheckCheck className="h-3.5 w-3.5" aria-hidden />
                {t('all')}
              </a>
            ) : (
              <Link
                href={FULL_PANEL_HREF}
                onClick={() => setOpen(false)}
                className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden />
                {t('all')}
              </Link>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
      <RootAlertDetailsDialog
        alert={detail}
        open={detailOpen}
        onOpenChange={(next) => {
          setDetailOpen(next);
          if (!next) setDetail(null);
        }}
      />
    </Popover.Root>
  );
}
