'use client';

import { Bell, CheckCheck, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { elapsed } from '@/lib/i18n/elapsed';
import { useNotifications } from '@/lib/notifications-context';
import { markAllFeedbackSeen } from '@/lib/feedback-updates';
import { useDashboard } from '@/lib/dashboard-context';

export function NotificationsBell() {
  const t = useTranslations('shell.notifications');
  const format = useFormatter();
  const {
    notifications,
    unreadCount,
    permission,
    requestPermission,
    markAllRead,
    markRead,
    clearAll,
  } = useNotifications();
  const { profile } = useDashboard();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="relative h-9 w-9 shrink-0 text-muted-foreground hover:text-foreground max-md:h-11 max-md:w-11"
          aria-label={t('title')}
          title={t('title')}
          data-tour="shell-notifications"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-danger px-1 text-center text-xs font-semibold text-danger-foreground">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[360px]">
        <DropdownMenuLabel className="flex items-center justify-between">
          <span>{t('title')}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {permission === 'granted' ? t('alertsOn') : t('alertsOff')}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {permission !== 'granted' && permission !== 'unsupported' && (
          <>
            <DropdownMenuItem onClick={() => void requestPermission()}>
              {t('enable')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {notifications.length === 0 ? (
          <div className="px-3 py-6 text-center text-sm text-muted-foreground">
            {t('empty')}
          </div>
        ) : (
          <div className="max-h-[340px] overflow-y-auto">
            {notifications.map((n) => (
              <DropdownMenuItem
                key={n.id}
                className="flex cursor-pointer items-start gap-2 py-2"
                onClick={() => {
                  markRead(n.id);
                  if (n.href) window.location.href = n.href;
                }}
              >
                <div className={`mt-1 h-2 w-2 rounded-full ${n.read ? 'bg-muted' : 'bg-primary'}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{n.title}</p>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{n.message}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {elapsed(format, n.createdAt, Date.now())}
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        )}
        <DropdownMenuSeparator />
        <div className="flex items-center justify-end gap-1 p-1">
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { markAllRead(); void markAllFeedbackSeen(profile?.role === 'ROOT'); }}>
            <CheckCheck className="mr-1 h-3.5 w-3.5" />
            {t('markAllRead')}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={clearAll} disabled={notifications.length === 0}>
            <Trash2 className="mr-1 h-3.5 w-3.5" />
            {t('clear')}
          </Button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
