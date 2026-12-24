'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { KeyRound, Loader2, Shield, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';
import { api } from '@/lib/api';
import { isNetworkError, NETWORK_ERROR_MESSAGE } from '@/lib/network-error';
import type { DbRoleInfo } from '@/lib/sql-workbench';
import { roleAttributes } from '@/lib/db-listing';

type ExtraRole = { id: string; label: string; roleName: string; memberOf: string; createdAt: string };

/**
 * The Roles tab of the Database page. The roles themselves (create, rotate password, drop, copy
 * connection strings) are managed on the Connection page, where the passwords and connection strings
 * live; this tab lists them so they can be found where people look for them, and links there.
 */
export function DatabaseRolesPanel({ projectId }: { projectId: string }) {
  const [roles, setRoles] = useState<ExtraRole[] | null>(null);
  const t = useTranslations('database.roles');
  const tAttributes = useTranslations('database.attributes');
  const tErrors = useTranslations('errors');
  const [error, setError] = useState<{ error: unknown } | null>(null);
  const [pgRoles, setPgRoles] = useState<DbRoleInfo[] | null>(null);
  const [pgError, setPgError] = useState<{ error: unknown } | null>(null);

  // The Postgres roles this project works with (#41): a closed set chosen by the server, never the whole catalog.
  useEffect(() => {
    let cancelled = false;
    api.projects
      .dbRoles(projectId)
      .then((r) => !cancelled && setPgRoles(r))
      .catch((err) => !cancelled && setPgError({ error: err }));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    api.projects
      .listExtraRoles(projectId)
      .then((r) => !cancelled && setRoles(r))
      .catch((err) => !cancelled && setError({ error: err }));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const manageHref = `/dashboard/projects/${projectId}/connect#database-roles`;

  const reason = (failure: unknown) =>
    errorText(isNetworkError(failure) ? new Error(NETWORK_ERROR_MESSAGE) : failure, tErrors, { fallback: t('requestFailed') });

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Users className="h-5 w-5" />
          {t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('intro')}
        </p>
        <Button asChild size="sm">
          <Link href={manageHref}>{t('manage')}</Link>
        </Button>
      </section>

      {error ? (
        <p role="alert" className="text-sm text-destructive">{t('loadFailed', { reason: reason(error.error) })}</p>
      ) : roles === null ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : roles.length === 0 ? (
        <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          {t('empty')}
        </div>
      ) : (
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left">
              <tr>
                <th className="whitespace-nowrap px-3 py-2">{t('role')}</th>
                <th className="whitespace-nowrap px-3 py-2">{t('label')}</th>
                <th className="whitespace-nowrap px-3 py-2">{t('memberOf')}</th>
                <th className="whitespace-nowrap px-3 py-2">{t('created')}</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="px-3 py-2 font-mono text-xs">{r.roleName}</td>
                  <td className="px-3 py-2">{r.label}</td>
                  <td className="px-3 py-2">{r.memberOf === 'none' ? t('none') : r.memberOf}</td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDate(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="space-y-2" data-testid="db-postgres-roles">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <KeyRound className="h-5 w-5" />
          {t('postgresTitle')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('postgresIntro')}
        </p>
        {pgError ? (
          <p role="alert" className="text-sm text-destructive">{t('postgresFailed', { reason: reason(pgError.error) })}</p>
        ) : pgRoles === null ? (
          <div className="flex h-16 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="overflow-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2">{t('role')}</th>
                  <th className="whitespace-nowrap px-3 py-2">{t('attributes')}</th>
                  <th className="whitespace-nowrap px-3 py-2">{t('memberOf')}</th>
                </tr>
              </thead>
              <tbody>
                {pgRoles.map((r) => (
                  <tr key={r.name} className="border-t align-top">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                      {r.name}
                      {r.isProjectOwner && <span className="ml-1.5 rounded bg-selected px-1 py-0.5 font-sans text-xs text-primary">{t('owner')}</span>}
                      {r.isExtraRole && <span className="ml-1.5 rounded bg-muted px-1 py-0.5 font-sans text-xs text-muted-foreground">{t('extra')}</span>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {roleAttributes(r, tAttributes).map((a) => (
                          <span key={a} className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs">{a}</span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{r.memberOf.length ? r.memberOf.join(', ') : t('none')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Shield className="h-5 w-5" />
          {t('apiTitle')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t.rich('apiIntro', {
            code: (chunks) => <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{chunks}</code>,
            link: (chunks) => (
              <Link className="text-link hover:underline" href={`/dashboard/projects/${projectId}/settings`}>
                {chunks}
              </Link>
            ),
          })}
        </p>
      </section>
    </div>
  );
}
