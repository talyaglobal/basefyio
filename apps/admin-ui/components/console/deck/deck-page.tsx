'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Code2, RefreshCw, RotateCcw } from 'lucide-react';
import { useDashboard } from '@/lib/dashboard-context';
import { api } from '@/lib/api';
import { collectPlaceholders, parseDeck, type Deck } from '@/lib/decks/schema';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState, PageHeader, Spinner } from '@/components/console/ui';
import { DeckViewer } from './deck-viewer';

type Source = 'saved' | 'built-in' | 'none';

/**
 * A console deck page. The deck is stored as JSON in the root-only ManagementDoc `slug`.
 * `builtIn` is the public-safe default shown while nothing is saved (product deck only); a deck
 * without one (investor) starts empty and is loaded through "Edit source".
 */
export function DeckPage({
  slug,
  title,
  description,
  builtIn,
  emptyHint,
}: {
  slug: string;
  title: string;
  description: string;
  builtIn?: Deck;
  emptyHint?: string;
}) {
  const { profile } = useDashboard();
  const router = useRouter();
  const isRoot = profile?.role === 'ROOT';

  const [deck, setDeck] = useState<Deck | null>(null);
  const [source, setSource] = useState<Source>('none');
  const [storedInvalid, setStoredInvalid] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const doc = await api.billing.managementDoc(slug);
      if (doc.content?.trim()) {
        const parsed = parseDeck(doc.content);
        if (parsed.ok) {
          setDeck(parsed.deck);
          setSource('saved');
          setStoredInvalid(null);
          return;
        }
        // A saved deck that no longer parses is shown as an error, never silently replaced.
        setStoredInvalid(parsed.errors);
      } else {
        setStoredInvalid(null);
      }
      setDeck(builtIn ?? null);
      setSource(builtIn ? 'built-in' : 'none');
    } catch (err) {
      setLoadError((err as Error).message || 'Failed to load the deck');
    } finally {
      setLoading(false);
    }
  }, [slug, builtIn]);

  useEffect(() => {
    if (profile && !isRoot) {
      router.replace('/dashboard');
      return;
    }
    if (isRoot) load();
  }, [profile, isRoot, load, router]);

  async function save(next: Deck) {
    await api.billing.managementDocSave(slug, { title: `${next.title} - ${next.subtitle ?? slug}`, content: JSON.stringify(next, null, 2) });
    setDeck(next);
    setSource('saved');
    setStoredInvalid(null);
    toast.success('Deck saved');
  }

  async function resetToBuiltIn() {
    if (!builtIn) return;
    const ok = await confirmDialog({
      title: 'Reset to the built-in deck?',
      description: 'The saved version is replaced by the built-in deck that ships with the console. This cannot be undone.',
      confirmText: 'Reset',
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.billing.managementDocSave(slug, { content: '' });
      setDeck(builtIn);
      setSource('built-in');
      setStoredInvalid(null);
      toast.success('Back to the built-in deck');
    } catch (err) {
      toast.error((err as Error).message || 'Reset failed');
    }
  }

  if (!profile || !isRoot) return null;

  const actions = (
    <>
      <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
        <Code2 className="mr-2 h-3.5 w-3.5" />
        Edit source
      </Button>
      {builtIn && source === 'saved' && (
        <Button variant="outline" size="sm" onClick={resetToBuiltIn}>
          <RotateCcw className="mr-2 h-3.5 w-3.5" />
          Reset to built-in
        </Button>
      )}
    </>
  );

  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        actions={
          <Button variant="ghost" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {storedInvalid && (
        <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm">
          <div className="font-medium text-red-700 dark:text-red-400">The saved deck does not parse; showing {builtIn ? 'the built-in deck' : 'nothing'} instead.</div>
          <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
            {storedInvalid.slice(0, 8).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={load} />
      ) : deck ? (
        <>
          {source === 'built-in' && (
            <p className="mb-3 text-xs text-muted-foreground">Showing the built-in deck. Edit source to save your own version.</p>
          )}
          <DeckViewer deck={deck} actions={actions} />
        </>
      ) : (
        <div className="rounded-lg border border-dashed py-16 text-center">
          <p className="text-sm text-muted-foreground">{emptyHint ?? 'No deck saved yet.'}</p>
          <Button className="mt-4" size="sm" onClick={() => setEditing(true)}>
            <Code2 className="mr-2 h-3.5 w-3.5" />
            Edit source
          </Button>
        </div>
      )}

      <EditSourceDialog
        open={editing}
        onOpenChange={setEditing}
        initial={deck ? JSON.stringify(deck, null, 2) : ''}
        onSave={save}
      />
    </div>
  );
}

function EditSourceDialog({
  open,
  onOpenChange,
  initial,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: string;
  onSave: (deck: Deck) => Promise<void>;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setText(initial);
  }, [open, initial]);

  const result = useMemo(() => (text.trim() ? parseDeck(text) : null), [text]);
  const gaps = result?.ok ? collectPlaceholders(result.deck).length : 0;

  async function loadFile(file: File) {
    setText(await file.text());
  }

  async function submit() {
    if (!result?.ok) return;
    setSaving(true);
    try {
      await onSave(result.deck);
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Edit deck source</DialogTitle>
          <DialogDescription>
            The deck as JSON. Paste it or load a file; it is checked as you type and saved for root users only.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <label className="cursor-pointer text-xs font-medium text-primary hover:underline">
              Load a .json file
              <input
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) loadFile(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            className="h-[50vh] font-mono text-xs"
            placeholder='{ "id": "investor", "title": "...", "version": "1", "updatedAt": "2026-12-01", "slides": [...] }'
          />
          {result && !result.ok && (
            <ul className="max-h-32 list-disc overflow-y-auto rounded border border-red-500/40 bg-red-500/5 py-2 pl-6 pr-2 text-xs text-red-700 dark:text-red-400">
              {result.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}
          {result?.ok && (
            <p className="text-xs text-emerald-700 dark:text-emerald-400">
              Valid: {result.deck.slides.length} slides{gaps ? `, ${gaps} owner input${gaps === 1 ? '' : 's'} open` : ''}.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!result?.ok || saving}>
            {saving ? 'Saving...' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
