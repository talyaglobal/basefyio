'use client';

/**
 * Row-level security policies for a project database: one card per table with
 * its RLS state and policies, and a dialog that builds a policy from parts —
 * template, command, roles, USING / WITH CHECK expressions. The SQL in the
 * preview comes from the API's dry run, so what the user reads is exactly what
 * will run; "Check" runs it in a transaction that is rolled back.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { ColumnInfo } from '@/lib/types';
import {
  applyTemplate,
  exposureWarning,
  missingGrantWarning,
  commandTakesUsing,
  commandTakesWithCheck,
  EMAIL_COLUMN_CANDIDATES,
  OWNER_COLUMN_CANDIDATES,
  pickColumn,
  pickOwnerColumn,
  ownerColumnWarning,
  ownerExpression,
  RLS_POLICY_COMMANDS,
  RLS_POLICY_TEMPLATES,
  type RlsHelpers,
  type RlsPoliciesOverview,
  type RlsPolicy,
  type RlsPolicyCommand,
  type RlsPolicyInput,
  type RlsPolicyRole,
  type RlsPolicyTable,
} from '@/lib/rls-policies';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { FormSelect } from '@/components/ui/form-select';

interface DialogTarget {
  table: RlsPolicyTable;
  policy: RlsPolicy | null;
}

export function RlsPolicyEditor({ projectId, focusTable = null }: { projectId: string; focusTable?: string | null }) {
  const t = useTranslations('rlsPolicies');
  const tErrors = useTranslations('errors');
  // `tErrors` changes with the language; loading must not run again for that.
  const errors = useRef(tErrors);
  errors.current = tErrors;
  const [overview, setOverview] = useState<RlsPoliciesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyTable, setBusyTable] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [uidBlockers, setUidBlockers] = useState<string[] | null>(null);
  const [switchingUid, setSwitchingUid] = useState(false);

  async function switchUidToUuid() {
    setSwitchingUid(true);
    try {
      const check = await api.projects.dbUidToUuid(projectId, true);
      if (check.blockers.length) {
        setUidBlockers(check.blockers);
        return;
      }
      const ok = await confirmDialog({
        title: t('uidToUuid.title'),
        description: t('uidToUuid.confirm'),
        confirmText: t('uidToUuid.switch'),
      });
      if (!ok) return;
      const r = await api.projects.dbUidToUuid(projectId);
      if (r.blockers.length) setUidBlockers(r.blockers);
      else {
        setUidBlockers(null);
        toast.success(t('uidToUuid.done'));
        await load();
      }
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSwitchingUid(false);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await api.projects.dbPolicies(projectId));
    } catch (err: any) {
      toast.error(errorText(err, errors.current));
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Opened from a table's "Security policies" menu entry: scroll to that table's card once (#594).
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusTable || !overview || focusedRef.current === focusTable) return;
    const el = document.getElementById(`rls-table-${focusTable}`);
    if (!el) return;
    focusedRef.current = focusTable;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focusTable, overview]);

  async function mutateTable(table: string, action: () => Promise<unknown>, done: string) {
    setBusyTable(table);
    try {
      await action();
      toast.success(done);
      await load();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setBusyTable(null);
    }
  }

  async function toggleRls(table: RlsPolicyTable, enabled: boolean) {
    if (!enabled) {
      const ok = await confirmDialog({
        title: t('disable.title', { table: table.name }),
        description: t('disable.description', { table: table.name }),
        confirmText: t('disable.confirm'),
        destructive: true,
      });
      if (!ok) return;
    } else if (table.policies.length === 0) {
      const ok = await confirmDialog({
        title: t('enable.title', { table: table.name }),
        description: t('banner.confirmNoPolicies'),
        confirmText: t('enable.confirm'),
      });
      if (!ok) return;
    }
    await mutateTable(table.name, () => api.projects.dbSetRls(projectId, { table: table.name, enabled }), t(enabled ? 'done.enabled' : 'done.disabled', { table: table.name }));
  }

  async function toggleForce(table: RlsPolicyTable) {
    const force = !table.rlsForced;
    if (force) {
      const ok = await confirmDialog({
        title: t('force.title', { table: table.name }),
        description: t('force.description'),
        confirmText: t('force.confirm'),
      });
      if (!ok) return;
    }
    await mutateTable(
      table.name,
      () => api.projects.dbSetRls(projectId, { table: table.name, enabled: true, force }),
      t(force ? 'done.forced' : 'done.unforced', { table: table.name }),
    );
  }

  async function dropPolicy(table: RlsPolicyTable, p: RlsPolicy) {
    const ok = await confirmDialog({
      title: t('drop.title'),
      description: t('drop.description', { policy: p.name, table: table.name }),
      confirmText: t('drop.confirm'),
      destructive: true,
    });
    if (!ok) return;
    await mutateTable(table.name, () => api.projects.dbDropPolicy(projectId, table.name, p.name), t('done.dropped', { policy: p.name }));
  }

  if (loading && !overview) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
        {t('loadFailed')}{' '}
        <button type="button" className="underline" onClick={() => void load()}>
          {t('tryAgain')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-3xl text-sm text-muted-foreground">
          {t.rich('intro', { code: (chunks) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{chunks}</code> })}
        </p>
        <Button variant="outline" size="icon" className="h-8 w-8 shrink-0" onClick={() => void load()} title={t('reload')}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {overview.helpers.uid === null && (
        <div className="rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
          {t.rich('noUidHelper', { call: "current_setting('request.jwt.claims', true)", code: (chunks) => <code>{chunks}</code> })}
        </div>
      )}

      {overview.helpers.uid === 'text' && (
        <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-2xl">
              {t.rich('uidToUuid.note', {
                cast: 'owner_id::text = auth.uid()',
                defaultCast: 'DEFAULT auth.uid()::uuid',
                code: (chunks) => <code>{chunks}</code>,
                strong: (chunks) => <strong>{chunks}</strong>,
              })}
            </p>
            <Button size="sm" variant="outline" disabled={switchingUid} onClick={() => void switchUidToUuid()}>
              {switchingUid ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
              {t('uidToUuid.switch')}
            </Button>
          </div>
          {uidBlockers && uidBlockers.length > 0 && (
            <div className="rounded border border-warning-border bg-warning-subtle p-2 text-warning-text">
              {t.rich('uidToUuid.blocked', { code: (chunks) => <code>{chunks}</code> })}
              <ul className="mt-1 list-disc pl-5 font-mono">
                {uidBlockers.map((b) => <li key={b}>{b}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {(() => {
        const exposed = overview.tables.filter((table) => exposureWarning(table, t));
        if (!exposed.length) return null;
        return (
          <div role="alert" className="rounded-md border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text">
            <p className="font-medium">
              {t('exposed.heading', { count: exposed.length, names: exposed.map((table) => table.name).join(', ') })}
            </p>
            <p className="mt-1">
              {t('exposed.help')}
            </p>
          </div>
        );
      })()}

      {overview.tables.length === 0 ? (
        <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          {t('noTables')}
        </div>
      ) : (
        overview.tables.map((table) => {
          const busy = busyTable === table.name;
          return (
            <div
              key={table.name}
              id={`rls-table-${table.name}`}
              className={`scroll-mt-4 rounded-md border ${focusTable === table.name ? 'ring-2 ring-ring' : ''}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-medium">{table.name}</span>
                  <Badge variant={table.rlsEnabled ? 'default' : 'outline'}>
                    {table.rlsForced ? t('badge.forced') : table.rlsEnabled ? t('badge.on') : t('badge.off')}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {t('policyCount', { count: table.policies.length })}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    {t('security')}
                    <Switch
                      checked={table.rlsEnabled}
                      disabled={busy}
                      onCheckedChange={(v) => void toggleRls(table, v)}
                      aria-label={t('securityOn', { table: table.name })}
                    />
                  </label>
                  {table.rlsEnabled && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void toggleForce(table)}>
                      {table.rlsForced ? t('stopForcing') : t('forceForOwner')}
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog({ table, policy: null })}>
                    <Plus className="mr-1.5 h-4 w-4" />
                    {t('newPolicy')}
                  </Button>
                  {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                </div>
              </div>

              {exposureWarning(table, t) && (
                <p className="border-b bg-danger-subtle px-3 py-2 text-xs font-medium text-danger-text">
                  {exposureWarning(table, t)}
                </p>
              )}
              {table.policies.length === 0 ? (
                <p className="px-3 py-3 text-xs text-muted-foreground">
                  {table.rlsEnabled
                    ? t('noPoliciesOn')
                    : t('noPoliciesOff')}
                </p>
              ) : (
                <div className="overflow-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="px-3 py-2 font-medium">{t('columns.name')}</th>
                        <th className="px-3 py-2 font-medium">{t('columns.command')}</th>
                        <th className="px-3 py-2 font-medium">{t('columns.roles')}</th>
                        <th className="px-3 py-2 font-medium">{t('columns.kind')}</th>
                        <th className="px-3 py-2 font-medium">USING</th>
                        <th className="px-3 py-2 font-medium">WITH CHECK</th>
                        <th className="w-20"><span className="sr-only">{t('columns.actions')}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {table.policies.map((p) => (
                        <tr key={p.name} className="border-b last:border-0 align-top">
                          <td className="px-3 py-2 font-mono text-xs">
                            {p.name}
                            {missingGrantWarning(table, p.command, p.roles, t) && (
                              <Badge variant="outline" className="ml-2 border-warning-border text-xs text-warning-text"
                                title={missingGrantWarning(table, p.command, p.roles, t)?.message}>
                                {t('missingGrant')}
                              </Badge>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-xs">{p.command}</td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {p.roles.map((r) => (
                                <Badge key={r} variant="secondary" className="font-mono text-xs"
                                  title={r === 'service_role' ? t('bypasses') : undefined}>
                                  {r}
                                </Badge>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-xs">{p.permissive ? t('permissive') : t('restrictive')}</td>
                          <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={p.using ?? ''}>
                            {p.using ?? '—'}
                          </td>
                          <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={p.withCheck ?? ''}>
                            {p.withCheck ?? '—'}
                          </td>
                          <td className="px-2 py-2">
                            <div className="flex items-center justify-end gap-1">
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground"
                                disabled={busy} title={t('editPolicy')} onClick={() => setDialog({ table, policy: p })}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                disabled={busy} title={t('dropPolicy')} onClick={() => void dropPolicy(table, p)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })
      )}

      {dialog && (
        <PolicyDialog
          projectId={projectId}
          table={dialog.table}
          policy={dialog.policy}
          helpers={overview.helpers}
          roles={overview.roles}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

/* ────────────────────────────── dialog ────────────────────────────── */

interface PolicyForm {
  name: string;
  command: RlsPolicyCommand;
  roles: RlsPolicyRole[];
  permissive: boolean;
  using: string;
  withCheck: string;
}

/**
 * The placeholder owner check, written for the type this project's auth.uid() returns: uuid in
 * projects created since December 2026 (and those that switched), text in older ones (#295).
 */
const ownerExample = (helpers: RlsHelpers) => ownerExpression(helpers, { name: 'user_id', type: 'uuid' });

function toInput(table: string, form: PolicyForm): RlsPolicyInput {
  const input: RlsPolicyInput = {
    table,
    name: form.name.trim(),
    command: form.command,
    roles: form.roles,
    permissive: form.permissive,
  };
  if (commandTakesUsing(form.command) && form.using.trim()) input.using = form.using;
  if (commandTakesWithCheck(form.command) && form.withCheck.trim()) input.withCheck = form.withCheck;
  return input;
}

function formFromPolicy(policy: RlsPolicy | null): PolicyForm {
  if (!policy) {
    return { name: '', command: 'SELECT', roles: ['authenticated'], permissive: true, using: '', withCheck: '' };
  }
  const known = new Set<string>(['anon', 'authenticated', 'service_role', 'public']);
  return {
    name: policy.name,
    command: policy.command,
    roles: policy.roles.filter((r): r is RlsPolicyRole => known.has(r)),
    permissive: policy.permissive,
    using: policy.using ?? '',
    withCheck: policy.withCheck ?? '',
  };
}

function PolicyDialog({
  projectId,
  table,
  policy,
  helpers,
  roles,
  onClose,
  onSaved,
}: {
  projectId: string;
  table: RlsPolicyTable;
  policy: RlsPolicy | null;
  helpers: RlsHelpers;
  roles: RlsPolicyRole[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('rlsPolicies');
  const tErrors = useTranslations('errors');
  const [form, setForm] = useState<PolicyForm>(() => formFromPolicy(policy));
  const [templateId, setTemplateId] = useState('');
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [columnName, setColumnName] = useState('');
  const [preview, setPreview] = useState<{ sql?: string; error?: unknown }>({});
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const previewSeq = useRef(0);

  const template = RLS_POLICY_TEMPLATES.find((item) => item.id === templateId);
  const column = columns.find((c) => c.name === columnName);

  useEffect(() => {
    api.projects
      .columns(projectId, table.name, table.schema)
      .then(setColumns)
      .catch(() => setColumns([]));
  }, [projectId, table.name, table.schema]);

  // A template fills the form; the user can edit anything afterwards.
  function chooseTemplate(id: string) {
    setTemplateId(id);
    const next = RLS_POLICY_TEMPLATES.find((item) => item.id === id);
    if (!next) return;
    let col: ColumnInfo | undefined;
    if (next.column) {
      const candidates = next.column === 'owner' ? OWNER_COLUMN_CANDIDATES : EMAIL_COLUMN_CANDIDATES;
      col =
        columns.find((c) => c.name === columnName) ??
        (next.column === 'owner' ? pickOwnerColumn(columns) : pickColumn(columns, candidates));
      setColumnName(col?.name ?? '');
    }
    const fill = applyTemplate(next, { helpers, column: col });
    setForm((f) => ({ ...f, ...fill, name: f.name || (policy ? f.name : next.id) }));
  }

  function chooseColumn(name: string) {
    setColumnName(name);
    if (!template?.column) return;
    const col = columns.find((c) => c.name === name);
    const fill = applyTemplate(template, { helpers, column: col });
    setForm((f) => ({ ...f, using: fill.using, withCheck: fill.withCheck }));
  }

  function toggleRole(role: RlsPolicyRole, on: boolean) {
    setForm((f) => ({
      ...f,
      roles: on ? [...f.roles.filter((r) => r !== role), role] : f.roles.filter((r) => r !== role),
    }));
  }

  // Live preview: the server builds and validates the SQL (dry run, no DB connection).
  useEffect(() => {
    if (!form.name.trim()) {
      setPreview({});
      return;
    }
    const seq = ++previewSeq.current;
    const input = toInput(table.name, form);
    const handle = setTimeout(async () => {
      try {
        const r = policy
          ? await api.projects.dbReplacePolicy(projectId, table.name, policy.name, { ...input, dryRun: true })
          : await api.projects.dbCreatePolicy(projectId, { ...input, dryRun: true });
        if (seq === previewSeq.current) setPreview({ sql: r.sql });
      } catch (err: any) {
        if (seq === previewSeq.current) setPreview({ error: err });
      }
    }, 400);
    return () => clearTimeout(handle);
  }, [form, policy, projectId, table.name]);

  async function check() {
    setChecking(true);
    try {
      const input = toInput(table.name, form);
      if (policy) await api.projects.dbReplacePolicy(projectId, table.name, policy.name, { ...input, dryRun: true, check: true });
      else await api.projects.dbCreatePolicy(projectId, { ...input, dryRun: true, check: true });
      toast.success(t('done.checked'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setChecking(false);
    }
  }

  async function apply() {
    setApplying(true);
    try {
      const input = toInput(table.name, form);
      if (policy) await api.projects.dbReplacePolicy(projectId, table.name, policy.name, input);
      else await api.projects.dbCreatePolicy(projectId, input);
      toast.success(t(policy ? 'done.updated' : 'done.created', { policy: input.name }));
      onSaved();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setApplying(false);
    }
  }

  const usingEnabled = commandTakesUsing(form.command);
  const withCheckEnabled = commandTakesWithCheck(form.command);
  const grantWarning = missingGrantWarning(table, form.command, form.roles, t);
  const canSubmit = form.name.trim().length > 0 && form.roles.length > 0 && !preview.error && !!preview.sql;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{policy ? t('dialog.editTitle', { policy: policy.name, table: table.name }) : t('dialog.newTitle', { table: table.name })}</DialogTitle>
          <DialogDescription>
            {policy
              ? t('dialog.editDescription')
              : t('dialog.newDescription')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('dialog.template')}</Label>
            <FormSelect aria-label={t('dialog.templateAria')} value={templateId} onChange={(e) => chooseTemplate(e.target.value)}
              className="h-9 w-full">
              <option value="">{t('dialog.byHand')}</option>
              {RLS_POLICY_TEMPLATES.map((item) => (
                <option key={item.id} value={item.id}>{t(`templates.${item.id}.label`)}</option>
              ))}
            </FormSelect>
            {template && <p className="text-xs text-muted-foreground">{t(`templates.${template.id}.description`)}</p>}
          </div>

          {template?.column && (
            <div className="space-y-1.5">
              <Label>{template.column === 'owner' ? t('dialog.ownerColumn') : t('dialog.emailColumn')}</Label>
              <FormSelect aria-label={t('dialog.columnAria')} value={columnName} onChange={(e) => chooseColumn(e.target.value)}
                className="h-9 w-full">
                {columns.length === 0 && <option value="">{t('dialog.noColumns')}</option>}
                {columns.length > 0 && !column && <option value="">{t('dialog.chooseColumn')}</option>}
                {columns.map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
                ))}
              </FormSelect>
              {template.column === 'owner' && ownerColumnWarning(column, t) && (
                <p className="text-xs text-warning-text">{ownerColumnWarning(column, t)}</p>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t('dialog.name')}</Label>
              <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="users_read_own_rows" spellCheck={false} />
            </div>
            <div className="space-y-1.5">
              <Label>{t('dialog.command')}</Label>
              <FormSelect aria-label={t('dialog.commandAria')} value={form.command}
                onChange={(e) => setForm((f) => ({ ...f, command: e.target.value as RlsPolicyCommand }))}
                className="h-9 w-full">
                {RLS_POLICY_COMMANDS.map((c) => <option key={c} value={c}>{c}</option>)}
              </FormSelect>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{t('dialog.roles')}</Label>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {roles.map((role) => (
                <label key={role} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={form.roles.includes(role)}
                    onChange={(e) => toggleRole(role, e.target.checked)} />
                  <span>
                    <span className="font-mono text-xs">{role}</span>
                    <span className="block text-xs text-muted-foreground">{t(`roleHints.${role}`)}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {grantWarning && (
            <div role="alert" className="rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
              <p>{grantWarning.message}</p>
              <pre className="mt-2 whitespace-pre-wrap font-mono">{grantWarning.sql}</pre>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>{t('dialog.kind')}</Label>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" checked={form.permissive} onChange={() => setForm((f) => ({ ...f, permissive: true }))} />
                {t('dialog.permissiveHint')}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={!form.permissive} onChange={() => setForm((f) => ({ ...f, permissive: false }))} />
                {t('dialog.restrictiveHint')}
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{t('dialog.using')}</Label>
            <Textarea value={form.using} disabled={!usingEnabled} spellCheck={false}
              onChange={(e) => setForm((f) => ({ ...f, using: e.target.value }))}
              placeholder={usingEnabled ? ownerExample(helpers) : t('dialog.usingUnused')}
              className="min-h-[64px] font-mono text-xs" />
          </div>

          <div className="space-y-1.5">
            <Label>{t('dialog.withCheck')}</Label>
            <Textarea value={form.withCheck} disabled={!withCheckEnabled} spellCheck={false}
              onChange={(e) => setForm((f) => ({ ...f, withCheck: e.target.value }))}
              placeholder={
                !withCheckEnabled
                  ? t('dialog.withCheckUnused', { command: form.command })
                  : form.command === 'INSERT'
                    ? ownerExample(helpers)
                    : t('dialog.withCheckOptional')
              }
              className="min-h-[64px] font-mono text-xs" />
          </div>

          <div className="space-y-1.5">
            <Label>{t('dialog.sql')}</Label>
            {preview.error ? (
              <pre className="whitespace-pre-wrap rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">{errorText(preview.error, tErrors)}</pre>
            ) : preview.sql ? (
              <pre className="whitespace-pre-wrap rounded-md border bg-muted/30 p-3 font-mono text-xs">{preview.sql}</pre>
            ) : (
              <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                {t('dialog.previewHint')}
              </p>
            )}
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={applying}>{t('dialog.cancel')}</Button>
          <Button variant="secondary" onClick={() => void check()} disabled={!canSubmit || checking || applying}
            title={t('dialog.checkTitle')}>
            {checking && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('dialog.check')}
          </Button>
          <Button onClick={() => void apply()} disabled={!canSubmit || applying}>
            {applying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {policy ? t('dialog.save') : t('dialog.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
