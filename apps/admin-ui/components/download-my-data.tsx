'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { formatBytes, formatDateTime } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { Download, Loader2, Mail } from 'lucide-react';
import { api, type AccountExportOverview, type AccountExportStatus } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const POLL_MS = 4000;

function when(iso?: string | null): string {
  return iso ? formatDateTime(iso) : '';
}

function sizeText(bytes?: number): string {
  return bytes ? formatBytes(bytes) : '';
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
  const t = useTranslations('account.download');
  const serverTexts = useServerTexts(status?.state === 'failed');
  const tErrors = useTranslations('errors');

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
    const timer = setTimeout(async () => {
      const next = await api.auth.accountExportStatus(status.id).catch(() => null);
      if (next) setStatus(next);
    }, POLL_MS);
    return () => clearTimeout(timer);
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
      toast.success(t('started'));
      void api.auth.accountExportOverview().then(setOverview).catch(() => undefined);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('startFailed') }));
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
      toast.success(t('codeSent'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('codeFailed') }));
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
      toast.error(errorText(err, tErrors, { fallback: t('downloadFailed') }));
      void load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div id="download-my-data" className="rounded-lg border bg-card p-6 space-y-4 scroll-mt-20">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <Download className="h-4 w-4" />
        {t('title')}
      </h2>
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>{t('included')}</p>
        <p>{t('excluded')}</p>
      </div>

      <div role="status" aria-live="polite" className="text-sm">
        {loadError && <p className="text-destructive">{t('loadFailed')}</p>}
        {pending && (
          <p className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('preparing')}
          </p>
        )}
        {status?.state === 'ready' && (
          <p>
            {status.size
              ? t('readyWithSize', { date: when(status.readyAt), size: sizeText(status.size), until: when(status.expiresAt) })
              : t('ready', { date: when(status.readyAt), until: when(status.expiresAt) })}
          </p>
        )}
        {status?.state === 'failed' && <p className="text-destructive">{status.error ? t('failedWithReason', { reason: serverTexts.text(status.error, status.errorCode) }) : t('failed')}</p>}
        {status?.state === 'expired' && <p className="text-muted-foreground">{t('expired')}</p>}
        {limited && !pending && (
          <p className="text-muted-foreground">{t('nextAllowed', { date: when(overview?.nextAllowedAt) })}</p>
        )}
      </div>

      {status?.state === 'ready' && (
        <div className="flex justify-end">
          <Button size="sm" onClick={download} disabled={busy !== null}>
            {busy === 'download' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
            {t('downloadZip')}
          </Button>
        </div>
      )}

      {overview && !limited && !pending && (
        <form onSubmit={start} className="space-y-3">
          {byEmail ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t('codeIntro')}
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-2">
                  <Label htmlFor="export-email-code">{t('codeLabel')}</Label>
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
                  {codeSent ? t('sendNewCode') : t('sendCode')}
                </Button>
              </div>
            </>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="export-password">{t('password')}</Label>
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
                  <Label htmlFor="export-totp">{t('totp')}</Label>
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
              {t('request')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
