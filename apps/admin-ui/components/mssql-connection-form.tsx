'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_CA_BYTES } from '@/lib/postgres-migration';
import { DATABASE_FIELD_HINT } from '@/lib/migration-databases';
import { MSSQL_READ_ONLY_USER, parseMssqlPort, type MssqlForm } from '@/lib/mssql-migration';

/**
 * The connection fields of the SQL Server source (connection string or separate fields, the certificate options and the
 * read-only login hint). The values are held by the migration dialog, in memory only.
 */
export function MssqlConnectionForm({
  form,
  onChange,
  onTrustChecked,
}: {
  form: MssqlForm;
  onChange: (patch: Partial<MssqlForm>) => void;
  /** The trust box was ticked (the dialog writes its console line once). */
  onTrustChecked: () => void;
}) {
  const portInvalid = parseMssqlPort(form.port) == null;
  const noManagers = { 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;
  const plain = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } as const;
  return (
    <>
      <fieldset className="min-w-0 space-y-1.5">
        <legend className="mb-1.5 text-sm font-medium">Connect with</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['string', 'Connection string'],
              ['fields', 'Separate fields'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-1.5 text-sm">
              <input
                type="radio"
                name="mssql-connection-mode"
                value={mode}
                className="h-3.5 w-3.5 shrink-0 accent-primary"
                checked={form.mode === mode}
                // A database picked for the other form of the connection does not carry over.
                onChange={() => onChange({ mode, database: '' })}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'string' ? (
        <div className="space-y-2">
          <Label htmlFor="mssql-connection-string">Connection string</Label>
          <PasswordInput
            id="mssql-connection-string"
            value={form.connectionString}
            onChange={(e) => onChange({ connectionString: e.target.value })}
            placeholder="Server=tcp:host,1433;Database=dbname;User ID=user;Password=…"
            required
            // A secret being pasted, never a login for this site: keep password managers out.
            name="mssql-connection-string"
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            {...noManagers}
            aria-describedby="mssql-connection-hint"
          />
          <p id="mssql-connection-hint" className="text-xs text-muted-foreground">
            An ADO.NET string (Server=...;Database=...), a JDBC sqlserver:// string or an mssql:// URL. Without a
            database name in it, Test connection lists the databases on the server to pick one or several (one new
            project each). It carries the password, so it is masked, sent once over TLS and not saved. Encryption is always on;
            SQL Server logins only, and give the port rather than an instance name.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="mssql-host">Host</Label>
              <Input
                id="mssql-host"
                value={form.host}
                onChange={(e) => onChange({ host: e.target.value })}
                placeholder="myserver.database.windows.net"
                required
                name="mssql-host"
                {...plain}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mssql-port">Port</Label>
              <Input
                id="mssql-port"
                value={form.port}
                onChange={(e) => onChange({ port: e.target.value })}
                inputMode="numeric"
                name="mssql-port"
                autoComplete="off"
                aria-invalid={portInvalid ? true : undefined}
                aria-describedby={portInvalid ? 'mssql-port-error' : undefined}
              />
            </div>
          </div>
          {portInvalid && (
            <p id="mssql-port-error" className="text-xs text-danger-text">
              The port must be a number from 1 to 65535.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="mssql-database">
              Database <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="mssql-database"
              value={form.database}
              onChange={(e) => onChange({ database: e.target.value })}
              placeholder="shop"
              name="mssql-database"
              {...plain}
              aria-describedby="mssql-database-hint"
            />
            <p id="mssql-database-hint" className="text-xs text-muted-foreground">
              {DATABASE_FIELD_HINT}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mssql-user">User</Label>
            <Input
              id="mssql-user"
              value={form.user}
              onChange={(e) => onChange({ user: e.target.value })}
              placeholder="basefyio_reader"
              required
              name="mssql-user"
              {...plain}
              {...noManagers}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="mssql-password">Password</Label>
            <PasswordInput
              id="mssql-password"
              value={form.password}
              onChange={(e) => onChange({ password: e.target.value })}
              name="mssql-password"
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
          <Label htmlFor="mssql-ca" className="text-xs">
            CA certificate (PEM)
          </Label>
          <Textarea
            id="mssql-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_CA_BYTES}
            placeholder="-----BEGIN CERTIFICATE-----"
            name="mssql-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="mssql-ca-hint"
          />
          <p id="mssql-ca-hint">
            The certificate authority that signed the server&apos;s certificate, for example a cloud provider&apos;s root.
            Up to 16 KB.
          </p>
        </div>
      </details>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">Use a read-only user</summary>
        <div className="mt-1 space-y-1.5">
          <p>basefyio only reads the source. Create a user that can do nothing else:</p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 px-2 py-1.5 text-foreground">
            <code>{MSSQL_READ_ONLY_USER}</code>
          </pre>
          <p>
            The server must accept encrypted connections from basefyio&apos;s addresses. With SNAPSHOT isolation allowed
            on the database, every table is read from one point in time.
          </p>
        </div>
      </details>
    </>
  );
}
