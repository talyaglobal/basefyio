'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Download, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { collectAll, importChunks, parseImportFile, type ChunkResult } from '@/lib/data-transfer';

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
      toast.success(`${docs.length} document(s) exported`);
    } catch (e: any) {
      toast.error(e?.message || 'Export failed');
    } finally {
      setBusy(null);
    }
  };

  const importFile = async (file: File) => {
    setBusy('import');
    try {
      const docs = parseImportFile(await file.text());
      const ok = await confirmDialog({
        title: 'Import documents?',
        description: `${docs.length} document(s) from ${file.name} are added to "${name}" as new documents. Existing documents are not changed.`,
        confirmText: 'Import',
      });
      if (!ok) return;
      const { imported, error } = await importChunks(docs, insertMany);
      if (error) toast.error(`${imported} of ${docs.length} imported, then it stopped. ${error}`, { duration: 15_000 });
      else toast.success(`${imported} document(s) imported`);
      if (imported) onImported();
    } catch (e: any) {
      toast.error(e?.message || 'Import failed');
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
        title="Download the documents matching the filter (all without one) as JSON"
      >
        {busy === 'export' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />}
        Export
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        onClick={() => fileInput.current?.click()}
        disabled={busy !== null}
        title="Add documents from a JSON file (an array of objects)"
      >
        {busy === 'import' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1 h-3.5 w-3.5" />}
        Import
      </Button>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label={`Import file for ${name}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importFile(file);
        }}
      />
    </>
  );
}
