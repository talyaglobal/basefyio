'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { Download, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { collectAll, importChunks, parseImportFile, TransferError, type ChunkResult } from '@/lib/data-transfer';

/** Export (JSON download) and Import (JSON file) buttons of a document list (#175). */
export function DocumentsTransfer({
  name,
  fetchPage,
  insertMany,
  onImported,
}: {
  name: string;
  fetchPage: (offset: number, limit: number) => Promise<{ rows: Record<string, unknown>[]; total: number }>;
  insertMany: (docs: Record<string, unknown>[]) => Promise<ChunkResult>;
  onImported: () => void;
}) {
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const t = useTranslations('documents.transfer');
  const tErrors = useTranslations('errors');
  const failure = (e: unknown, fallback: string) =>
    e instanceof TransferError ? t(e.key, e.values) : errorText(e, tErrors, { fallback });

  const exportDocs = async () => {
    setBusy('export');
    try {
      const docs = await collectAll(fetchPage);
      const url = URL.createObjectURL(new Blob([JSON.stringify(docs, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t('exported', { count: docs.length, shown: String(docs.length) }));
    } catch (e: any) {
      toast.error(failure(e, t('exportFailed')));
    } finally {
      setBusy(null);
    }
  };

  const importFile = async (file: File) => {
    setBusy('import');
    try {
      const docs = parseImportFile(await file.text());
      const ok = await confirmDialog({
        title: t('confirmTitle'),
        description: t('confirm', { count: docs.length, shown: String(docs.length), file: file.name, name }),
        confirmText: t('import'),
      });
      if (!ok) return;
      const { imported, error } = await importChunks(docs, insertMany, {
        atDocument: (position, message) => t('atDocument', { position: String(position), error: message }),
        documentNumber: (position) => t('documentNumber', { position: String(position) }),
      }, (err) => errorText(err, tErrors));
      if (error) toast.error(t('stopped', { imported: String(imported), total: String(docs.length), error }), { duration: 15_000 });
      else toast.success(t('imported', { count: imported, shown: String(imported) }));
      if (imported) onImported();
    } catch (e: any) {
      toast.error(failure(e, t('importFailed')));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        onClick={() => void exportDocs()}
        disabled={busy !== null}
        title={t('exportTitle')}
      >
        {busy === 'export' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
        {t('export')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        onClick={() => fileInput.current?.click()}
        disabled={busy !== null}
        title={t('importTitle')}
      >
        {busy === 'import' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1 h-3.5 w-3.5" />}
        {t('import')}
      </Button>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label={t('fileAria', { name })}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importFile(file);
        }}
      />
    </>
  );
}
