'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Download, Loader2, Mail } from 'lucide-react';
import { api, type AccountExportOverview, type AccountExportStatus } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const POLL_MS = 4000;

function when(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '';
}

function sizeText(bytes?: number): string {
  if (!bytes) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Account page: "Download my data" (GDPR Art. 15/20, KVKK m.11). Confirms who the user is
 * again (password, or a mailed code for Google/GitHub accounts), starts the export, polls it,
 * and downloads the ZIP. `initialExportId` is the id from the "ready" mail link.
 */
export function DownloadMyData({ initialExportId }: { initialExportId?: string | null }) {
  const [overview, setOverview] = useState<AccountExportOverview | null>(null);
  const [status, setStatus] = useState<AccountExportStatus | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState<null | 'request' | 'code' | 'download'>(null);

  const load = useCallback(async () => {
    try {
      const o = await api.auth.accountExportOverview();
      setOverview(o);
      let s = o.latest;
      if (initialExportId && initialExportId !== s?.id) {
        s = await api.auth.accountExportStatus(initialExportId).catch(() => s);
      }
      setStatus(s);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [initialExportId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the export is being made.
  const pending = status?.state === 'queued' || status?.state === 'running';
  useEffect(() => {
    if (!pending || !status) return;
    const t = setTimeout(async () => {
      const next = await api.auth.accountExportStatus(status.id).catch(() => null);
      if (next) setStatus(next);
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [pending, status]);

  const limited = !!overview?.nextAllowedAt && Date.parse(overview.nextAllowedAt) > Date.now();
  const byEmail = overview?.reauth === 'email_code';

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('request');
    try {
      const s = await api.auth.requestAccountExport(
        byEmail ? { emailCode } : { password, ...(overview?.twoFactor ? { code } : {}) },
      );
      setStatus(s);
      setPassword('');
      setCode('');
      setEmailCode('');
      setCodeSent(false);
      toast.success('Export started. We will e-mail you when it is ready.');
      void api.auth.accountExportOverview().then(setOverview).catch(() => undefined);
    } catch (err: any) {
      toast.error(err?.message || 'Could not start the export');
      if (err?.status === 429) void load();
    } finally {
      setBusy(null);
    }
  };

  const sendCode = async () => {
    setBusy('code');
    try {
      await api.auth.sendAccountExportEmailCode();
      setCodeSent(true);
      toast.success('We sent a code to your e-mail address.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not send the code');
    } finally {
      setBusy(null);
    }
  };

  const download = async () => {
    if (!status) return;
    setBusy('download');
    try {
      const { blob, filename } = await api.auth.downloadAccountExport(status.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      toast.error(err?.message || 'Download failed');
      void load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div id="download-my-data" className="rounded-lg border bg-card p-6 space-y-4 scroll-mt-20">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <Download className="h-4 w-4" />
        Download my data
      </h2>
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>
          Get a copy of the personal data basefyio keeps about your account, as a ZIP of JSON files: your profile and
          preferences, consent records, organization memberships and roles, billing records of organizations you own,
          API token details (names and prefixes, never the tokens), actions recorded with you as the actor, and the
          feedback you wrote.
        </p>
        <p>
          Not included: passwords and secrets, other people&apos;s personal data, and project data. Download a project
          with its own export on the project&apos;s Backup &amp; Export page. You can ask for one export every 24 hours;
          it is kept for 7 days.
        </p>
      </div>

      <div role="status" aria-live="polite" className="text-sm">
        {loadError && <p className="text-destructive">Could not load the export status. Reload the page to try again.</p>}
        {pending && (
          <p className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Preparing your export. You can leave this page; we will e-mail you when it is ready.
          </p>
        )}
        {status?.state === 'ready' && (
          <p>
            Your export from {when(status.readyAt)} is ready{status.size ? ` (${sizeText(status.size)})` : ''}. Available
            until {when(status.expiresAt)}.
          </p>
        )}
        {status?.state === 'failed' && <p className="text-destructive">{status.error || 'The export failed.'} You can start a new one.</p>}
        {status?.state === 'expired' && <p className="text-muted-foreground">Your last export has expired.</p>}
        {limited && !pending && (
          <p className="text-muted-foreground">You can request your next export after {when(overview?.nextAllowedAt)}.</p>
        )}
      </div>

      {status?.state === 'ready' && (
        <div className="flex justify-end">
          <Button size="sm" onClick={download} disabled={busy !== null}>
            {busy === 'download' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
            Download ZIP
          </Button>
        </div>
      )}

      {overview && !limited && !pending && (
        <form onSubmit={start} className="space-y-3">
          {byEmail ? (
            <>
              <p className="text-xs text-muted-foreground">
                To confirm it is you, we send a 6-digit code to your e-mail address.
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-2">
                  <Label htmlFor="export-email-code">Code from the e-mail</Label>
                  <Input
                    id="export-email-code"
                    name="one-time-code"
                    value={emailCode}
                    onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    required
                    disabled={!codeSent}
                    className="w-40"
                  />
                </div>
                <Button type="button" variant="outline" size="sm" onClick={sendCode} disabled={busy !== null}>
                  {busy === 'code' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Mail className="mr-1.5 h-3.5 w-3.5" />}
                  {codeSent ? 'Send a new code' : 'Send code'}
                </Button>
              </div>
            </>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="export-password">Your password</Label>
                <Input
                  id="export-password"
                  name="current-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>
              {overview.twoFactor && (
                <div className="space-y-2">
                  <Label htmlFor="export-totp">Authenticator code</Label>
                  <Input
                    id="export-totp"
                    name="one-time-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6,8}"
                    required
                  />
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy !== null || (byEmail && !codeSent)}>
              {busy === 'request' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
              Request my data
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
