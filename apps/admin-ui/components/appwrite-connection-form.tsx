'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_CA_BYTES } from '@/lib/postgres-migration';
import type { AppwriteForm } from '@/lib/appwrite-migration';

/**
 * The connection fields of the Appwrite source (endpoint, project ID, API key, optional database ID and the
 * certificate options). The values are held by the migration dialog, in memory only.
 */
export function AppwriteConnectionForm({
  form,
  onChange,
  onTrustChecked,
}: {
  form: AppwriteForm;
  onChange: (patch: Partial<AppwriteForm>) => void;
  /** The trust box was ticked (the dialog writes its console line once). */
  onTrustChecked: () => void;
}) {
  const t = useTranslations('migration.appwrite');
  const tShared = useTranslations('migration.connection');
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="appwrite-endpoint">{t('endpoint')}</Label>
        <Input
          id="appwrite-endpoint"
          type="url"
          value={form.endpoint}
          onChange={(e) => onChange({ endpoint: e.target.value })}
          placeholder="https://cloud.appwrite.io/v1"
          required
          name="appwrite-endpoint"
          inputMode="url"
          {...plain}
          aria-describedby="appwrite-endpoint-hint"
        />
        <p id="appwrite-endpoint-hint" className="text-xs text-muted-foreground">
          {t('endpointHint', { url: 'https://fra.cloud.appwrite.io/v1' })}
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="appwrite-project">{t('projectId')}</Label>
          <Input
            id="appwrite-project"
            value={form.projectId}
            onChange={(e) => onChange({ projectId: e.target.value })}
            required
            maxLength={36}
            name="appwrite-project"
            {...plain}
          />
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="appwrite-database">{t('databaseId')}</Label>
          <Input
            id="appwrite-database"
            value={form.databaseId}
            onChange={(e) => onChange({ databaseId: e.target.value })}
            maxLength={36}
            placeholder={t('everyDatabase')}
            name="appwrite-database"
            {...plain}
            aria-describedby="appwrite-database-hint"
          />
          <p id="appwrite-database-hint" className="text-xs text-muted-foreground">
            {t('databaseHint')}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="appwrite-key">{t('apiKey')}</Label>
        <PasswordInput
          id="appwrite-key"
          value={form.apiKey}
          onChange={(e) => onChange({ apiKey: e.target.value })}
          required
          // A secret being pasted, never a login for this site: keep password managers out.
          name="appwrite-api-key"
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          {...noManagers}
          aria-describedby="appwrite-key-hint"
        />
        <p id="appwrite-key-hint" className="text-xs text-muted-foreground">
          {t('apiKeyHint')}
        </p>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs">
        <input
          type="checkbox"
          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
          checked={form.trustCertificate}
          onChange={(e) => {
            onChange({ trustCertificate: e.target.checked });
            if (e.target.checked) onTrustChecked();
          }}
        />
        <span className="min-w-0">
          <span className="font-medium text-foreground">{tShared('trust')}</span>
          <span className="mt-0.5 block text-muted-foreground">
            {t('trustHint')}
          </span>
        </span>
      </label>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">{tShared('serverCa')}</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="appwrite-ca" className="text-xs">
            {tShared('caPem')}
          </Label>
          <Textarea
            id="appwrite-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            // i18n-lint-disable-next-line -- the first line of a certificate file
            placeholder="-----BEGIN CERTIFICATE-----"
            name="appwrite-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="appwrite-ca-hint"
          />
          <p id="appwrite-ca-hint">{tShared('caHint')}</p>
        </div>
      </details>
    </>
  );
}
