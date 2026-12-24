'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { errorText } from '@/lib/i18n/error-text';
import { Copy, Check } from 'lucide-react';
import { api } from '@/lib/api';
import type { OrganizationKind } from '@/lib/types';
import { useDashboard } from '@/lib/dashboard-context';
import { useOrganization } from '@/contexts/organization-context';
import { SELECTABLE_ORGANIZATION_KINDS } from '@/components/organization-kind';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { FormSelect } from '@/components/ui/form-select';

export default function OrganizationSettingsPage() {
  const tOrganizations = useTranslations('organizations');
  const t = useTranslations('org.settings');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const { organization, refresh } = useOrganization();
  const { teams, refreshTeams, setActiveTeamId } = useDashboard();
  const membership = teams.find((item) => item.id === organization?.id);
  const canEdit = membership?.role === 'OWNER' || membership?.role === 'ADMIN';
  const isOwner = membership?.role === 'OWNER';

  const [name, setName] = useState('');
  const [kind, setKind] = useState<OrganizationKind>('COMPANY');
  const [description, setDescription] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  // Built on the client only, so the server-rendered markup matches.
  const [address, setAddress] = useState('');

  useEffect(() => {
    if (!organization) return;
    setAddress(`${window.location.origin}/dashboard/org/${organization.organizationId}`);
  }, [organization?.organizationId]);

  useEffect(() => {
    if (!organization) return;
    setName(organization.name);
    setKind(organization.kind);
    setDescription(organization.description ?? '');
    setWebsiteUrl(organization.websiteUrl ?? '');
    setLogoUrl(organization.logoUrl ?? '');
  }, [organization?.id, organization?.name, organization?.kind, organization?.description, organization?.websiteUrl, organization?.logoUrl]);

  if (!organization) {
    return <div className="h-40 rounded-md border bg-muted/30" />;
  }

  async function save() {
    if (!organization) return;
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 60) {
      toast.error(t('nameLength'));
      return;
    }
    setSaving(true);
    try {
      await api.organizations.update(organization.organizationId, {
        ...(trimmed !== organization.name ? { name: trimmed } : {}),
        ...(!organization.isPersonal && kind !== organization.kind ? { kind } : {}),
        description: description.trim() || null,
        websiteUrl: websiteUrl.trim() || null,
        logoUrl: logoUrl.trim() || null,
      });
      toast.success(t('updated'));
      refresh();
      refreshTeams();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('saveFailed') }));
    } finally {
      setSaving(false);
    }
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  async function remove() {
    if (!organization) return;
    const ok = await confirmDialog({
      title: t('confirmTitle'),
      description: t('confirmDescription'),
      confirmText: t('confirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.teams.deleteTeam(organization.id);
      toast.success(t('deleted'));
      const personal = teams.find((item) => item.isPersonal) ?? teams.find((item) => item.id !== organization.id);
      if (personal) {
        setActiveTeamId(personal.id);
        await api.teams.setActive(personal.id).catch(() => {});
      }
      refreshTeams();
      router.push('/dashboard/projects');
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
    }
  }

  return (
    <div className="max-w-2xl space-y-8">
      <section className="space-y-4 rounded-md border p-5" data-tour="org-settings-profile">
        <div>
          <h2 className="font-semibold">{t('profile')}</h2>
          <p className="text-xs text-muted-foreground">
            {canEdit ? t('canEdit') : t('readOnly')}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="org-name">{t('name')}</Label>
          <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} maxLength={60} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="org-kind">{t('type')}</Label>
          {organization.isPersonal ? (
            <p className="text-sm text-muted-foreground">
              {tOrganizations('personalNote')}
            </p>
          ) : (
            <FormSelect
              id="org-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as OrganizationKind)}
              disabled={!canEdit}
              className="h-9 w-full disabled:opacity-60"
>
              {SELECTABLE_ORGANIZATION_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {tOrganizations(`kind.${k.value}.label`)}
                </option>
              ))}
            </FormSelect>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="org-description">{t('description')}</Label>
          <Textarea
            id="org-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={!canEdit}
            maxLength={512}
            rows={3}
            placeholder={t('descriptionPlaceholder')}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="org-website">{t('website')}</Label>
            <Input
              id="org-website"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              disabled={!canEdit}
              // i18n-lint-disable-next-line -- the start of an address
              placeholder="https://"
              maxLength={512}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-logo">{t('logo')}</Label>
            <Input
              id="org-logo"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              disabled={!canEdit}
              // i18n-lint-disable-next-line -- a sample address
              placeholder="https://…/logo.png"
              maxLength={1024}
            />
          </div>
        </div>

        {canEdit && (
          <div className="flex justify-end">
            <Button onClick={save} disabled={saving} data-tour="org-settings-save">
              {saving ? t('saving') : t('save')}
            </Button>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-md border p-5" data-tour="org-settings-address">
        <div>
          <h2 className="font-semibold">{t('address')}</h2>
          <p className="text-xs text-muted-foreground">
            {t('addressHint')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <code className="flex-1 truncate rounded-md border bg-muted/40 px-3 py-2 text-xs">{address}</code>
          <Button variant="outline" size="sm" onClick={copyAddress} aria-label={t('copyAddress')}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </section>

      {isOwner && !organization.isPersonal && (
        <section className="space-y-3 rounded-md border border-destructive/40 p-5">
          <div>
            <h2 className="font-semibold text-destructive">{t('delete')}</h2>
            <p className="text-xs text-muted-foreground">
              {t('deleteHint')}
            </p>
          </div>
          <Button variant="destructive" size="sm" onClick={remove} disabled={organization.counts.projects > 0}>
            {t('delete')}
          </Button>
          {organization.counts.projects > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('stillHasProjects', { count: organization.counts.projects })}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
