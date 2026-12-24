'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, FolderOpen, LayoutDashboard, RotateCcw, SearchX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Logo } from '@/components/ui/logo';

interface NotFoundAction {
  label: string;
  href: string;
  icon?: 'dashboard' | 'projects';
}

/**
 * The "page / project not found" state, used by the not-found pages and the
 * project layout. It replaces the bare framework 404 (no logo, no way back)
 * and the generic "Failed to load project" toast.
 */
export function NotFoundView({
  title,
  description,
  code = '404',
  actions,
  showBack = true,
  onRetry,
  fullPage = false,
}: {
  title?: string;
  description?: string;
  code?: string | null;
  actions?: NotFoundAction[];
  showBack?: boolean;
  /** Shown as "Try again" for failures that may be temporary. */
  onRetry?: () => void;
  /** Standalone page (outside the dashboard chrome): adds the basefyio logo. */
  fullPage?: boolean;
}) {
  const t = useTranslations('common.notFound');
  const router = useRouter();
  const links: NotFoundAction[] = actions ?? [
    { label: t('dashboard'), href: '/dashboard', icon: 'dashboard' },
    { label: t('projects'), href: '/dashboard/projects', icon: 'projects' },
  ];

  const body = (
    <div data-tour-block className="mx-auto flex w-full max-w-md flex-col items-center px-4 py-16 text-center">
      <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-md bg-muted">
        <SearchX className="h-7 w-7 text-muted-foreground" aria-hidden />
      </div>
      {code && (
        <p className="text-xs font-semibold text-muted-foreground">{t('code', { code })}</p>
      )}
      <h1 className="mt-2 font-display text-title-lg tracking-normal text-foreground">{title ?? t('title')}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description ?? t('description')}</p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        {onRetry && (
          <Button onClick={onRetry}>
            <RotateCcw className="mr-1.5 h-4 w-4" />
            {t('retry')}
          </Button>
        )}
        {links.map((action, i) => {
          const Icon = action.icon === 'projects' ? FolderOpen : action.icon === 'dashboard' ? LayoutDashboard : null;
          return (
            <Button key={action.href} variant={i === 0 && !onRetry ? 'default' : 'outline'} asChild>
              <Link href={action.href}>
                {Icon && <Icon className="mr-1.5 h-4 w-4" />}
                {action.label}
              </Link>
            </Button>
          );
        })}
        {showBack && (
          <Button variant="ghost" onClick={() => router.back()}>
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            {t('back')}
          </Button>
        )}
      </div>
    </div>
  );

  if (!fullPage) return body;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="border-b bg-background">
        <div className="flex h-14 items-center px-4 sm:px-6">
          <Link href="/dashboard" className="flex items-center gap-2 text-foreground">
            <Logo height={20} title="basefyio" className="text-logo" />
          </Link>
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center">{body}</main>
    </div>
  );
}
