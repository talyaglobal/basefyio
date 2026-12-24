'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Code2, RefreshCw, RotateCcw } from 'lucide-react';
import { useDashboard } from '@/lib/dashboard-context';
import { api } from '@/lib/api';
import { collectPlaceholders, parseDeck, type Deck, type DeckIssue } from '@/lib/decks/schema';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState, PageHeader, Spinner } from '@/components/console/ui';
import { describeDeckIssue } from './deck-problem';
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
  const text = useTranslations('consoleDecks.page');
  const invalid = useTranslations('consoleDecks.invalid');
  const { profile } = useDashboard();
  const router = useRouter();
  const isRoot = profile?.role === 'ROOT';

  const [deck, setDeck] = useState<Deck | null>(null);
  const [source, setSource] = useState<Source>('none');
  const [storedInvalid, setStoredInvalid] = useState<DeckIssue[] | null>(null);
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
        setStoredInvalid(parsed.issues);
      } else {
        setStoredInvalid(null);
      }
      setDeck(builtIn ?? null);
      setSource(builtIn ? 'built-in' : 'none');
    } catch (err) {
      setLoadError((err as Error).message || '');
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
    toast.success(text('saved'));
  }

  async function resetToBuiltIn() {
    if (!builtIn) return;
    const ok = await confirmDialog({
      title: text('resetDialog.title'),
      description: text('resetDialog.description'),
      confirmText: text('resetDialog.confirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.billing.managementDocSave(slug, { content: '' });
      setDeck(builtIn);
      setSource('built-in');
      setStoredInvalid(null);
      toast.success(text('wasReset'));
    } catch (err) {
      toast.error((err as Error).message || text('resetFailed'));
    }
  }

  if (!profile || !isRoot) return null;

  const actions = (
    <>
      <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
        <Code2 className="mr-2 h-3.5 w-3.5" />
        {text('editSource')}
      </Button>
      {builtIn && source === 'saved' && (
        <Button variant="outline" size="sm" onClick={resetToBuiltIn}>
          <RotateCcw className="mr-2 h-3.5 w-3.5" />
          {text('resetToBuiltIn')}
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
            {text('refresh')}
          </Button>
        }
      />

      {storedInvalid && (
        <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm">
          <div className="font-medium text-red-700 dark:text-red-400">{builtIn ? text('invalidShowingBuiltIn') : text('invalidShowingNothing')}</div>
          <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
            {storedInvalid.slice(0, 8).map((e, i) => (
              <li key={i}>{describeDeckIssue(invalid, e)}</li>
            ))}
          </ul>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : loadError !== null ? (
        <ErrorState message={loadError || text('loadFailed')} onRetry={load} />
      ) : deck ? (
        <>
          {source === 'built-in' && (
            <p className="mb-3 text-xs text-muted-foreground">{text('showingBuiltIn')}</p>
          )}
          <DeckViewer deck={deck} actions={actions} />
        </>
      ) : (
        <div className="rounded-lg border border-dashed py-16 text-center">
          <p className="text-sm text-muted-foreground">{emptyHint ?? text('empty')}</p>
          <Button className="mt-4" size="sm" onClick={() => setEditing(true)}>
            <Code2 className="mr-2 h-3.5 w-3.5" />
            {text('editSource')}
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
  const dialog = useTranslations('consoleDecks.editor');
  const invalid = useTranslations('consoleDecks.invalid');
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
      toast.error((err as Error).message || dialog('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{dialog('title')}</DialogTitle>
          <DialogDescription>
            {dialog('description')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <label className="cursor-pointer text-xs font-medium text-primary hover:underline">
              {dialog('loadFile')}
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
              {result.issues.map((e, i) => (
                <li key={i}>{describeDeckIssue(invalid, e)}</li>
              ))}
            </ul>
          )}
          {result?.ok && (
            <p className="text-xs text-emerald-700 dark:text-emerald-400">
              {gaps
                ? dialog('validWithGaps', { slides: result.deck.slides.length, gaps })
                : dialog('valid', { slides: result.deck.slides.length })}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {dialog('cancel')}
          </Button>
          <Button onClick={submit} disabled={!result?.ok || saving}>
            {saving ? dialog('saving') : dialog('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
