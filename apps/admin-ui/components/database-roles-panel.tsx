'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, Shield, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { friendlyError } from '@/lib/network-error';

type ExtraRole = { id: string; label: string; roleName: string; memberOf: string; createdAt: string };

/**
 * The Roles tab of the Database page. The roles themselves (create, rotate password, drop, copy
 * connection strings) are managed on the Connection page, where the passwords and connection strings
 * live; this tab lists them so they can be found where people look for them, and links there.
 */
export function DatabaseRolesPanel({ projectId }: { projectId: string }) {
  const [roles, setRoles] = useState<ExtraRole[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.projects
      .listExtraRoles(projectId)
      .then((r) => !cancelled && setRoles(r))
      .catch((err) => !cancelled && setError(friendlyError(err)));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const manageHref = `/dashboard/projects/${projectId}/connect#database-roles`;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Users className="h-5 w-5" />
          Database roles
        </h2>
        <p className="text-sm text-muted-foreground">
          Named login roles for individual services or workers, each optionally a member of a group role. Create a role,
          rotate its password or drop it on the Connection page, where its connection strings are.
        </p>
        <Button asChild size="sm">
          <Link href={manageHref}>Manage roles</Link>
        </Button>
      </section>

      {error ? (
        <p role="alert" className="text-sm text-destructive">Could not load roles. {error}</p>
      ) : roles === null ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : roles.length === 0 ? (
        <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          No extra roles yet.
        </div>
      ) : (
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left">
              <tr>
                <th className="px-3 py-2">Role</th>
                <th className="px-3 py-2">Label</th>
                <th className="px-3 py-2">Member of</th>
                <th className="px-3 py-2">Created</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="px-3 py-2 font-mono text-xs">{r.roleName}</td>
                  <td className="px-3 py-2">{r.label}</td>
                  <td className="px-3 py-2">{r.memberOf === 'none' ? 'none' : r.memberOf}</td>
                  <td className="px-3 py-2 text-muted-foreground">{new Date(r.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Shield className="h-5 w-5" />
          API roles
        </h2>
        <p className="text-sm text-muted-foreground">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">anon</code>,{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">authenticated</code> and{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">service_role</code> are the roles your API keys run
          as. What they may read or write is controlled by{' '}
          <Link className="text-primary hover:underline" href={`/dashboard/projects/${projectId}/settings`}>
            Settings &rarr; Data access
          </Link>{' '}
          and by Row Level Security policies (the Policies tab).
        </p>
      </section>
    </div>
  );
}
