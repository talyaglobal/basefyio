'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_CA_BYTES } from '@/lib/postgres-migration';
import { MYSQL_READ_ONLY_USER, parseMysqlPort, type MysqlForm } from '@/lib/mysql-migration';

/**
 * The connection fields of the MySQL source (connection string or separate fields, the certificate options and the
 * read-only login hint). The values are held by the migration dialog, in memory only.
 */
export function MysqlConnectionForm({
  form,
  onChange,
  onTrustChecked,
}: {
  form: MysqlForm;
  onChange: (patch: Partial<MysqlForm>) => void;
  /** The trust box was ticked (the dialog writes its console line once). */
  onTrustChecked: () => void;
}) {
  const t = useTranslations('migration.mysql');
  const tShared = useTranslations('migration.connection');
  const portInvalid = parseMysqlPort(form.port) == null;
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
              ['fields', 'separateFields'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-1.5 text-sm">
              <input
                type="radio"
                name="mysql-connection-mode"
                value={mode}
                className="h-3.5 w-3.5 shrink-0 accent-primary"
                checked={form.mode === mode}
                // A database picked for the other form of the connection does not carry over.
                onChange={() => onChange({ mode, database: '' })}
              />
              {tShared(label)}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'string' ? (
        <div className="space-y-2">
          <Label htmlFor="mysql-connection-string">{tShared('connectionString')}</Label>
          <PasswordInput
            id="mysql-connection-string"
            value={form.connectionString}
            onChange={(e) => onChange({ connectionString: e.target.value })}
            placeholder="mysql://user:password@host:3306/dbname"
            required
            // A secret being pasted, never a login for this site: keep password managers out.
            name="mysql-connection-string"
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            {...noManagers}
            aria-describedby="mysql-connection-hint"
          />
          <p id="mysql-connection-hint" className="text-xs text-muted-foreground">
            {t('stringHint')}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="mysql-host">{tShared('host')}</Label>
              <Input
                id="mysql-host"
                value={form.host}
                onChange={(e) => onChange({ host: e.target.value })}
                placeholder="db.example.com"
                required
                name="mysql-host"
                {...plain}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mysql-port">{tShared('port')}</Label>
              <Input
                id="mysql-port"
                value={form.port}
                onChange={(e) => onChange({ port: e.target.value })}
                inputMode="numeric"
                name="mysql-port"
                autoComplete="off"
                aria-invalid={portInvalid ? true : undefined}
                aria-describedby={portInvalid ? 'mysql-port-error' : undefined}
              />
            </div>
          </div>
          {portInvalid && (
            <p id="mysql-port-error" className="text-xs text-danger-text">
              {tShared('portInvalid')}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="mysql-database">
              {tShared.rich('database', { optional: (chunks) => <span className="font-normal text-muted-foreground">{chunks}</span> })}
            </Label>
            <Input
              id="mysql-database"
              value={form.database}
              onChange={(e) => onChange({ database: e.target.value })}
              placeholder="shop"
              name="mysql-database"
              {...plain}
              aria-describedby="mysql-database-hint"
            />
            <p id="mysql-database-hint" className="text-xs text-muted-foreground">
              {tShared('databaseHint')}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mysql-user">{tShared('user')}</Label>
            <Input
              id="mysql-user"
              value={form.user}
              onChange={(e) => onChange({ user: e.target.value })}
              placeholder="basefyio_reader"
              required
              name="mysql-user"
              {...plain}
              {...noManagers}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="mysql-password">{tShared('password')}</Label>
            <PasswordInput
              id="mysql-password"
              value={form.password}
              onChange={(e) => onChange({ password: e.target.value })}
              name="mysql-password"
              autoComplete="new-password"
              spellCheck={false}
              {...noManagers}
            />
          </div>
        </>
      )}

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
          <Label htmlFor="mysql-ca" className="text-xs">
            {tShared('caPem')}
          </Label>
          <Textarea
            id="mysql-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            // i18n-lint-disable-next-line -- the first line of a certificate file
            placeholder="-----BEGIN CERTIFICATE-----"
            name="mysql-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="mysql-ca-hint"
          />
          <p id="mysql-ca-hint">
            {tShared('caHintCloud')}
          </p>
        </div>
      </details>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">{tShared('readOnlyUser')}</summary>
        <div className="mt-1 space-y-1.5">
          <p>{tShared('readOnlyIntro')}</p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 px-2 py-1.5 text-foreground">
            <code>{MYSQL_READ_ONLY_USER}</code>
          </pre>
          <p>{t('readOnlyAfter')}</p>
        </div>
      </details>
    </>
  );
}
