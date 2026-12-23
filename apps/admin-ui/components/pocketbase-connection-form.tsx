'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_CA_BYTES } from '@/lib/postgres-migration';
import type { PocketbaseForm } from '@/lib/pocketbase-migration';

/**
 * The connection fields of the PocketBase source (the server URL, a superuser login or an API token, and the
 * certificate options). The values are held by the migration dialog, in memory only.
 */
export function PocketbaseConnectionForm({
  form,
  onChange,
  onTrustChecked,
}: {
  form: PocketbaseForm;
  onChange: (patch: Partial<PocketbaseForm>) => void;
  /** The trust box was ticked (the dialog writes its console line once). */
  onTrustChecked: () => void;
}) {
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="pocketbase-url">PocketBase URL</Label>
        <Input
          id="pocketbase-url"
          type="url"
          value={form.url}
          onChange={(e) => onChange({ url: e.target.value })}
          placeholder="https://pb.example.com"
          required
          name="pocketbase-url"
          inputMode="url"
          {...plain}
          aria-describedby="pocketbase-url-hint"
        />
        <p id="pocketbase-url-hint" className="text-xs text-muted-foreground">
          The address the PocketBase dashboard runs on, without /_/. It must use https://; basefyio only reads.
        </p>
      </div>

      <fieldset className="min-w-0 space-y-1.5">
        <legend className="mb-1.5 text-sm font-medium">Sign in with</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['password', 'Superuser email and password'],
              ['token', 'API token'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-1.5 text-sm">
              <input
                type="radio"
                name="pocketbase-login-mode"
                value={mode}
                className="h-3.5 w-3.5 shrink-0 accent-primary"
                checked={form.mode === mode}
                onChange={() => onChange({ mode })}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'password' ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="pocketbase-email">Superuser email</Label>
            <Input
              id="pocketbase-email"
              type="email"
              value={form.email}
              onChange={(e) => onChange({ email: e.target.value })}
              placeholder="admin@example.com"
              required
              name="pocketbase-email"
              {...plain}
              {...noManagers}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pocketbase-password">Password</Label>
            <PasswordInput
              id="pocketbase-password"
              value={form.password}
              onChange={(e) => onChange({ password: e.target.value })}
              required
              // The source's login, never a login for this site: keep password managers out.
              name="pocketbase-password"
              autoComplete="new-password"
              spellCheck={false}
              {...noManagers}
              aria-describedby="pocketbase-login-hint"
            />
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <Label htmlFor="pocketbase-token">API token</Label>
          <PasswordInput
            id="pocketbase-token"
            value={form.token}
            onChange={(e) => onChange({ token: e.target.value })}
            required
            name="pocketbase-token"
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            {...noManagers}
            aria-describedby="pocketbase-login-hint"
          />
        </div>
      )}
      <p id="pocketbase-login-hint" className="text-xs text-muted-foreground">
        Reading every collection needs a superuser. The login is sent once over TLS, used only to read and not saved.
        {form.mode === 'token' ? ' The token must be a superuser auth token that is still valid.' : ''}
      </p>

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
            self-signed server you control.
          </span>
        </span>
      </label>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">Server CA certificate (optional)</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="pocketbase-ca" className="text-xs">
            CA certificate (PEM)
          </Label>
          <Textarea
            id="pocketbase-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            placeholder="-----BEGIN CERTIFICATE-----"
            name="pocketbase-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="pocketbase-ca-hint"
          />
          <p id="pocketbase-ca-hint">The certificate authority that signed the server&apos;s certificate. Up to 16 KB.</p>
        </div>
      </details>
    </>
  );
}
