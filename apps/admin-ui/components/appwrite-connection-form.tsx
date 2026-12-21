'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_CA_BYTES } from '@/lib/postgres-migration';
import type { AppwriteForm } from '@/lib/appwrite-migration';
import { APPWRITE_DATABASE_HINT } from '@/lib/migration-databases';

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
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="appwrite-endpoint">API endpoint</Label>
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
          Shown in the Appwrite console under the project&apos;s Settings, for example https://fra.cloud.appwrite.io/v1.
          It must use https://.
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="appwrite-project">Project ID</Label>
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
          <Label htmlFor="appwrite-database">Database ID (optional)</Label>
          <Input
            id="appwrite-database"
            value={form.databaseId}
            onChange={(e) => onChange({ databaseId: e.target.value })}
            maxLength={36}
            placeholder="Every database"
            name="appwrite-database"
            {...plain}
            aria-describedby="appwrite-database-hint"
          />
          <p id="appwrite-database-hint" className="text-xs text-muted-foreground">
            {APPWRITE_DATABASE_HINT}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="appwrite-key">API key</Label>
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
          Create a key with the read scopes only: databases.read, collections.read, attributes.read and documents.read. It
          is sent once over TLS, used only to read and not saved.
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
          <span className="font-medium text-foreground">Trust this certificate</span>
          <span className="mt-0.5 block text-muted-foreground">
            The connection stays encrypted but the server&apos;s certificate is not checked. Use this only for a
            self-hosted server with a self-signed certificate you control.
          </span>
        </span>
      </label>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">Server CA certificate (optional)</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="appwrite-ca" className="text-xs">
            CA certificate (PEM)
          </Label>
          <Textarea
            id="appwrite-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            placeholder="-----BEGIN CERTIFICATE-----"
            name="appwrite-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="appwrite-ca-hint"
          />
          <p id="appwrite-ca-hint">The certificate authority that signed the server&apos;s certificate. Up to 16 KB.</p>
        </div>
      </details>
    </>
  );
}
