'use client';

import { useTranslations } from 'next-intl';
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
  const t = useTranslations('migration.pocketbase');
  const tShared = useTranslations('migration.connection');
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="pocketbase-url">{t('url')}</Label>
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
          {t('urlHint')}
        </p>
      </div>

      <fieldset className="min-w-0 space-y-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t('signInWith')}</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['password', 'modePassword'],
              ['token', 'modeToken'],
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
              {t(label)}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'password' ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="pocketbase-email">{t('email')}</Label>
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
            <Label htmlFor="pocketbase-password">{tShared('password')}</Label>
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
          <Label htmlFor="pocketbase-token">{t('token')}</Label>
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
        {form.mode === 'token' ? t('loginHintToken') : t('loginHint')}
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
          <span className="font-medium text-foreground">{tShared('trust')}</span>
          <span className="mt-0.5 block text-muted-foreground">
            {tShared('trustSelfSigned')}
          </span>
        </span>
      </label>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">{tShared('serverCa')}</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="pocketbase-ca" className="text-xs">
            {tShared('caPem')}
          </Label>
          <Textarea
            id="pocketbase-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            // i18n-lint-disable-next-line -- the first line of a certificate file
            placeholder="-----BEGIN CERTIFICATE-----"
            name="pocketbase-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="pocketbase-ca-hint"
          />
          <p id="pocketbase-ca-hint">{tShared('caHint')}</p>
        </div>
      </details>
    </>
  );
}
