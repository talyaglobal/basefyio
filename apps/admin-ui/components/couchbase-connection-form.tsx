'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import {
  MAX_COUCHBASE_CA_BYTES,
  MAX_COUCHBASE_CONNECTION_STRING,
  parseCouchbasePort,
  type CouchbaseForm,
} from '@/lib/couchbase-migration';

/**
 * The connection fields of the Couchbase source (a couchbases:// string or a host and port, the bucket, the login,
 * the certificate options and the read-only role hint). The values are held by the migration dialog, in memory only.
 */
export function CouchbaseConnectionForm({
  form,
  onChange,
  onTrustChecked,
}: {
  form: CouchbaseForm;
  onChange: (patch: Partial<CouchbaseForm>) => void;
  /** The trust box was ticked (the dialog writes its console line once). */
  onTrustChecked: () => void;
}) {
  const t = useTranslations('migration.couchbase');
  const tShared = useTranslations('migration.connection');
  const portInvalid = parseCouchbasePort(form.port) == null;
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <fieldset className="min-w-0 space-y-1.5">
        <legend className="mb-1.5 text-sm font-medium">{tShared('connectWith')}</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['string', 'connectionString'],
              ['host', 'hostAndPort'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-1.5 text-sm">
              <input
                type="radio"
                name="couchbase-connection-mode"
                value={mode}
                className="h-3.5 w-3.5 shrink-0 accent-primary"
                checked={form.mode === mode}
                onChange={() => onChange({ mode })}
              />
              {tShared(label)}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'string' ? (
        <div className="space-y-2">
          <Label htmlFor="couchbase-connection-string">{tShared('connectionString')}</Label>
          <Input
            id="couchbase-connection-string"
            value={form.connectionString}
            onChange={(e) => onChange({ connectionString: e.target.value })}
            placeholder="couchbases://cb.abcd1234.cloud.couchbase.com"
            required
            maxLength={MAX_COUCHBASE_CONNECTION_STRING}
            name="couchbase-connection-string"
            {...plain}
            aria-describedby="couchbase-connection-hint"
          />
          <p id="couchbase-connection-hint" className="text-xs text-muted-foreground">
            {t('stringHint')}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="couchbase-host">{tShared('host')}</Label>
              <Input
                id="couchbase-host"
                value={form.host}
                onChange={(e) => onChange({ host: e.target.value })}
                placeholder="cb.example.com"
                required
                name="couchbase-host"
                {...plain}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="couchbase-port">{t('queryPort')}</Label>
              <Input
                id="couchbase-port"
                value={form.port}
                onChange={(e) => onChange({ port: e.target.value })}
                inputMode="numeric"
                name="couchbase-port"
                autoComplete="off"
                aria-invalid={portInvalid ? true : undefined}
                aria-describedby={portInvalid ? 'couchbase-port-error' : undefined}
              />
            </div>
          </div>
          {portInvalid && (
            <p id="couchbase-port-error" className="text-xs text-danger-text">
              {tShared('portInvalid')}
            </p>
          )}
        </>
      )}

      <div className="space-y-2">
        <Label htmlFor="couchbase-bucket">
          {t.rich('bucket', { optional: (chunks) => <span className="font-normal text-muted-foreground">{chunks}</span> })}
        </Label>
        <Input
          id="couchbase-bucket"
          value={form.bucket}
          onChange={(e) => onChange({ bucket: e.target.value })}
          placeholder="travel-sample"
          maxLength={100}
          name="couchbase-bucket"
          {...plain}
          aria-describedby="couchbase-bucket-hint"
        />
        <p id="couchbase-bucket-hint" className="text-xs text-muted-foreground">
          {t('bucketHint')}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="couchbase-user">{t('userName')}</Label>
        <Input
          id="couchbase-user"
          value={form.username}
          onChange={(e) => onChange({ username: e.target.value })}
          placeholder="basefyio_reader"
          required
          maxLength={128}
          name="couchbase-user"
          {...plain}
          {...noManagers}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="couchbase-password">{tShared('password')}</Label>
        <PasswordInput
          id="couchbase-password"
          value={form.password}
          onChange={(e) => onChange({ password: e.target.value })}
          maxLength={1024}
          // A secret being typed, never a login for this site: keep password managers out.
          name="couchbase-password"
          autoComplete="new-password"
          spellCheck={false}
          {...noManagers}
          aria-describedby="couchbase-password-hint"
        />
        <p id="couchbase-password-hint" className="text-xs text-muted-foreground">
          {t('passwordHint')}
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
        <summary className="cursor-pointer select-none hover:text-foreground">{t('clusterCa')}</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="couchbase-ca" className="text-xs">
            {tShared('caPem')}
          </Label>
          <Textarea
            id="couchbase-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_COUCHBASE_CA_BYTES}
            // i18n-lint-disable-next-line -- the first line of a certificate file
            placeholder="-----BEGIN CERTIFICATE-----"
            name="couchbase-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="couchbase-ca-hint"
          />
          <p id="couchbase-ca-hint">
            {t('caHint')}
          </p>
        </div>
      </details>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">{tShared('readOnlyUser')}</summary>
        <div className="mt-1 space-y-1.5">
          <p>
            {t('readOnlyIntro')}
          </p>
          <p className="font-medium text-foreground">
            {t('readOnlyRoles', { dataReader: 'Data Reader (data_reader)', querySelect: 'Query Select (query_select)' })}
          </p>
          <p>
            {t('readOnlyIndex')}
          </p>
        </div>
      </details>
    </>
  );
}
