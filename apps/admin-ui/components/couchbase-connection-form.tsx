'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { Textarea } from '@/components/ui/textarea';
import {
  COUCHBASE_READ_ONLY_ROLES,
  MAX_COUCHBASE_CA_BYTES,
  MAX_COUCHBASE_CONNECTION_STRING,
  parseCouchbasePort,
  type CouchbaseForm,
} from '@/lib/couchbase-migration';
import { BUCKET_FIELD_HINT } from '@/lib/migration-databases';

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
  const portInvalid = parseCouchbasePort(form.port) == null;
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
              ['host', 'Host and port'],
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
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'string' ? (
        <div className="space-y-2">
          <Label htmlFor="couchbase-connection-string">Connection string</Label>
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
            A couchbases:// string with one or more hosts, as Capella or your cluster shows it. basefyio reads through the
            cluster&apos;s Query service over TLS (port 18093), so that port must accept basefyio&apos;s addresses.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="couchbase-host">Host</Label>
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
              <Label htmlFor="couchbase-port">Query TLS port</Label>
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
              The port must be a number from 1 to 65535.
            </p>
          )}
        </>
      )}

      <div className="space-y-2">
        <Label htmlFor="couchbase-bucket">
          Bucket <span className="font-normal text-muted-foreground">(optional)</span>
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
          {BUCKET_FIELD_HINT} Every scope and collection of the bucket is listed; the system scope is left out.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="couchbase-user">User name</Label>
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
        <Label htmlFor="couchbase-password">Password</Label>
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
          Sent once over TLS and not saved.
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
            The connection stays encrypted but the cluster&apos;s certificate is not checked. Use this only for a
            self-signed cluster you control; for Capella, paste its CA certificate below instead.
          </span>
        </span>
      </label>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">Cluster CA certificate (optional)</summary>
        <div className="mt-2 space-y-1.5">
          <Label htmlFor="couchbase-ca" className="text-xs">
            CA certificate (PEM)
          </Label>
          <Textarea
            id="couchbase-ca"
            value={form.caCertificate}
            onChange={(e) => onChange({ caCertificate: e.target.value })}
            rows={5}
            maxLength={MAX_COUCHBASE_CA_BYTES}
            placeholder="-----BEGIN CERTIFICATE-----"
            name="couchbase-ca-certificate"
            spellCheck={false}
            autoComplete="off"
            className="text-xs"
            aria-describedby="couchbase-ca-hint"
          />
          <p id="couchbase-ca-hint">
            The certificate authority that signed the cluster&apos;s certificate (Capella: the cluster&apos;s Security
            Certificate). Up to 16 KB.
          </p>
        </div>
      </details>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">Use a read-only user</summary>
        <div className="mt-1 space-y-1.5">
          <p>
            basefyio only reads the source: every statement is sent with the Query service&apos;s read-only flag. A user
            with only these roles is enough:
          </p>
          <p className="font-medium text-foreground">{COUCHBASE_READ_ONLY_ROLES}</p>
          <p>
            A collection is read in key order: on Couchbase Server before 7.6 it needs a primary index (CREATE PRIMARY
            INDEX ON the collection). One without is listed under Not migrated.
          </p>
        </div>
      </details>
    </>
  );
}
