'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, FilePlus, FileText, Loader2, Pencil, Rocket, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { bytesToText, findEntrypoint, packTarGz, textToBytes, unpackTarGz } from '@/lib/functions-archive';
import {
  buildFileTree,
  filePathProblem,
  filesDiffer,
  hasEntrypoint,
  isBinaryFile,
  isEntrypointPath,
  onActiveVersionChange,
  type FilesSnapshot,
  type TreeNode,
} from '@/lib/function-files';
import { latestRequest } from '@/lib/latest-request';
import { useLeaveGuard } from '@/lib/use-leave-guard';
import { getTemplate } from '@/lib/function-templates';
import type { DeployResult, EdgeFunction } from '@/lib/functions';
import { TemplatePicker } from './template-picker';
import { errorText } from '@/lib/i18n/error-text';

interface EditorFile {
  path: string;
  binary: boolean;
  /** Original bytes, kept for binary files. */
  bytes: Uint8Array;
  text: string;
}

/** Last deployed (or opened) state per path: the text, or null for a binary file. */
type Baseline = FilesSnapshot;

function toEditorFiles(files: Array<{ path: string; data: Uint8Array }>): EditorFile[] {
  return files.map((f) => {
    const binary = isBinaryFile(f.path, f.data);
    return { path: f.path, binary, bytes: f.data, text: binary ? '' : bytesToText(f.data) };
  });
}

function baselineOf(files: EditorFile[]): Baseline {
  return new Map(files.map((f) => [f.path, f.binary ? null : f.text]));
}

/** Multi-file editor: a tree on the left, the selected text file on the right. Deploy packs every file. */
export function CodeTab({ projectId, fn, onDeployed }: { projectId: string; fn: EdgeFunction; onDeployed: () => void }) {
  const t = useTranslations('functions.code');
  const tPath = useTranslations('functions.code.path');
  const tErrors = useTranslations('errors');
  // Read through a ref where the source is loaded: a change of language must not load it again.
  const text = useRef(t);
  text.current = t;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ failure: unknown } | null>(null);
  const [files, setFiles] = useState<EditorFile[]>([]);
  const [baseline, setBaseline] = useState<Baseline>(new Map());
  const [selected, setSelected] = useState('index.ts');
  const [fresh, setFresh] = useState(false);
  const [templateId, setTemplateId] = useState('hello');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [pathForm, setPathForm] = useState<{ mode: 'add' | 'rename'; value: string } | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [activate, setActivate] = useState(true);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [deployError, setDeployError] = useState<{ failure: unknown } | null>(null);
  /** The files as they were opened (a version or a template): anything else on screen was typed here. */
  const [opened, setOpened] = useState<Baseline>(new Map());
  const [openVersion, setOpenVersion] = useState<number | null>(null);
  /** Another version became active while there are unsaved changes. */
  const [newerActive, setNewerActive] = useState<number | null>(null);
  const requests = useRef(latestRequest()).current;

  const applyTemplate = useCallback((id: string) => {
    setTemplateId(id);
    const next = toEditorFiles(getTemplate(id).files.map((f) => ({ path: f.path, data: textToBytes(f.content) })));
    setFiles(next);
    setOpened(baselineOf(next));
    setSelected('index.ts');
    setPathForm(null);
  }, []);

  const activeRef = useRef(fn.activeVersion);
  activeRef.current = fn.activeVersion;

  const load = useCallback(async () => {
    const newest = requests.next();
    setLoading(true);
    setLoadError(null);
    setNewerActive(null);
    try {
      let number = activeRef.current;
      if (number == null) {
        const versions = await api.functions.versions(projectId, fn.slug);
        number = versions.reduce<number | null>((max, v) => (max == null || v.number > max ? v.number : max), null);
      }
      if (!newest()) return;
      setOpenVersion(number);
      if (number == null) {
        setFresh(true);
        applyTemplate('hello');
        setBaseline(new Map());
      } else {
        const unpacked = await unpackTarGz(await api.functions.source(projectId, fn.slug, number));
        if (!newest()) return;
        const main = findEntrypoint(unpacked);
        if (!main) throw new Error(text.current('noEntrypoint'));
        const next = toEditorFiles(unpacked);
        setFresh(false);
        setFiles(next);
        setBaseline(baselineOf(next));
        setOpened(baselineOf(next));
        setSelected(main.path);
        setPathForm(null);
      }
    } catch (e: any) {
      if (newest()) setLoadError({ failure: e });
    } finally {
      if (newest()) setLoading(false);
    }
  }, [projectId, fn.slug, applyTemplate, requests]);

  useEffect(() => {
    void load();
  }, [load]);

  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const tree = useMemo(() => buildFileTree(paths), [paths]);
  const current = files.find((f) => f.path === selected) ?? null;
  const fileDirty = (f: EditorFile) => !baseline.has(f.path) || (!f.binary && baseline.get(f.path) !== f.text);
  const dirty = files.some(fileDirty) || [...baseline.keys()].some((p) => !paths.includes(p));
  const edited = !loading && loadError === null && filesDiffer(files, opened);
  useLeaveGuard(edited);

  // Activated elsewhere (Versions tab, CLI, a teammate): never replace what was typed here.
  const lastActive = useRef(fn.activeVersion);
  useEffect(() => {
    if (lastActive.current === fn.activeVersion) return;
    lastActive.current = fn.activeVersion;
    const next = onActiveVersionChange(fn.activeVersion, openVersion, edited);
    if (next === 'load') void load();
    else setNewerActive(next === 'tell' ? fn.activeVersion : null);
  }, [fn.activeVersion, openVersion, edited, load]);

  async function loadNewer() {
    const ok = await confirmDialog({
      title: t('loadNewerTitle', { version: String(newerActive) }),
      description: t('loadNewerText'),
      confirmText: t('loadNewerConfirm'),
      destructive: true,
    });
    if (ok) await load();
  }

  async function pickTemplate(id: string) {
    if (edited) {
      const ok = await confirmDialog({
        title: t('templateTitle'),
        description: t('templateText'),
        confirmText: t('templateConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    applyTemplate(id);
  }

  const entryOk = hasEntrypoint(paths);
  const pathProblem = pathForm
    ? filePathProblem(pathForm.value.trim(), pathForm.mode === 'rename' ? paths.filter((p) => p !== selected) : paths, tPath)
    : null;

  function editText(text: string) {
    setFiles((prev) => prev.map((f) => (f.path === selected ? { ...f, text } : f)));
  }

  function submitPath(e: React.FormEvent) {
    e.preventDefault();
    if (!pathForm) return;
    const value = pathForm.value.trim();
    if (pathProblem) return;
    if (pathForm.mode === 'add') {
      setFiles((prev) => [...prev, { path: value, binary: false, bytes: new Uint8Array(), text: '' }]);
      setSelected(value);
    } else {
      if (isEntrypointPath(selected) && !hasEntrypoint(paths.map((p) => (p === selected ? value : p)))) {
        toast.error(t('needsEntrypoint'));
        return;
      }
      setFiles((prev) => prev.map((f) => (f.path === selected ? { ...f, path: value } : f)));
      setSelected(value);
    }
    setPathForm(null);
  }

  function removeFile() {
    if (!current) return;
    if (isEntrypointPath(current.path) && paths.filter(isEntrypointPath).length === 1) {
      toast.error(t('entrypointKept'));
      return;
    }
    const rest = files.filter((f) => f.path !== current.path);
    setFiles(rest);
    setSelected((rest.find((f) => isEntrypointPath(f.path)) ?? rest[0])?.path ?? '');
    setPathForm(null);
  }

  async function deploy() {
    setDeploying(true);
    setDeployError(null);
    setResult(null);
    try {
      const archive = await packTarGz(files.map((f) => ({ path: f.path, data: f.binary ? f.bytes : textToBytes(f.text) })));
      const res = await api.functions.deploy(projectId, fn.slug, archive, { activate });
      setResult(res);
      if (res.version.status === 'READY') {
        // `files` is what was sent; anything typed while it was building stays on screen as unsaved.
        setBaseline(baselineOf(files));
        setOpened(baselineOf(files));
        setOpenVersion(res.version.number);
        setNewerActive(null);
        setFresh(false);
        toast.success(t('ready', { version: String(res.version.number) }));
      } else {
        toast.error(t('didNotBuild', { version: String(res.version.number) }));
      }
      onDeployed();
    } catch (e: any) {
      setDeployError({ failure: e });
    } finally {
      setDeploying(false);
    }
  }

  function renderNodes(nodes: TreeNode[], depth: number): React.ReactNode {
    return nodes.map((n) => {
      const indent = { paddingLeft: `${depth * 12 + 8}px` };
      if (n.kind === 'dir') {
        const open = !collapsed.has(n.path);
        return (
          <li key={`d:${n.path}`}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={open}
              onClick={() => setCollapsed((prev) => { const next = new Set(prev); if (open) next.add(n.path); else next.delete(n.path); return next; })}
              style={indent}
              className="h-auto w-full justify-start gap-1 py-1 pr-2 font-normal"
            >
              {open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
              {n.name}
            </Button>
            {open && <ul>{renderNodes(n.children, depth + 1)}</ul>}
          </li>
        );
      }
      const file = files.find((f) => f.path === n.path);
      const isSel = n.path === selected;
      return (
        <li key={`f:${n.path}`}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-current={isSel ? 'true' : undefined}
            onClick={() => { setSelected(n.path); setPathForm(null); }}
            style={indent}
            className={`h-auto w-full justify-start gap-1 py-1 pr-2 font-normal ${isSel ? 'bg-muted' : ''}`}
          >
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{n.name}</span>
            {file && fileDirty(file) && <span className="ml-auto text-muted-foreground" title={t('unsaved')} aria-label={t('unsaved')}>*</span>}
          </Button>
        </li>
      );
    });
  }

  if (loading) return <Skeleton className="h-64 w-full" />;
  if (loadError !== null) {
    return (
      <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
        {errorText(loadError.failure, tErrors, { fallback: t('loadFailed') })}
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {fresh && <TemplatePicker id="fn-code-template" value={templateId} onChange={(id) => void pickTemplate(id)} />}
      {newerActive != null && (
        <Alert
          variant="warning"
          title={t('activeNow', { version: String(newerActive) })}
          action={<Button size="sm" variant="outline" onClick={() => void loadNewer()}>{t('loadVersion', { version: String(newerActive) })}</Button>}
        >
          {openVersion != null
            ? t('staleFromVersion', { from: String(openVersion), active: String(newerActive) })
            : t('staleFromTemplate', { active: String(newerActive) })}
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{t('files')}</span>
            <div className="flex items-center gap-1">
              <Button type="button" variant="ghost" size="icon" aria-label={t('addFile')} onClick={() => setPathForm({ mode: 'add', value: current?.path.includes('/') ? current.path.slice(0, current.path.lastIndexOf('/') + 1) : '' })}>
                <FilePlus aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={t('renameFile')} disabled={!current} onClick={() => current && setPathForm({ mode: 'rename', value: current.path })}>
                <Pencil aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={t('deleteFile')} disabled={!current || (isEntrypointPath(current.path) && paths.filter(isEntrypointPath).length === 1)} onClick={removeFile}>
                <Trash2 aria-hidden />
              </Button>
            </div>
          </div>
          <ul className="max-h-[28rem] overflow-auto rounded-md border bg-background p-1" aria-label={t('filesLabel')}>
            {renderNodes(tree, 0)}
          </ul>
          {pathForm && (
            <form onSubmit={submitPath} className="flex flex-col gap-1.5">
              <Label htmlFor="fn-file-path">{pathForm.mode === 'add' ? t('newFilePath') : t('newPath')}</Label>
              <Input
                id="fn-file-path"
                value={pathForm.value}
                onChange={(e) => setPathForm({ ...pathForm, value: e.target.value })}
                placeholder="lib/util.ts"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!pathProblem && pathForm.value !== ''}
                aria-describedby="fn-file-path-help"
                autoFocus
              />
              <p id="fn-file-path-help" className={pathProblem && pathForm.value !== '' ? 'text-sm text-danger-text' : 'text-sm text-muted-foreground'}>
                {pathProblem && pathForm.value !== '' ? pathProblem : t('pathHelp')}
              </p>
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={!!pathProblem}>{pathForm.mode === 'add' ? t('add') : t('rename')}</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setPathForm(null)}>{t('cancel')}</Button>
              </div>
            </form>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          {current ? (
            <>
              <Label htmlFor="fn-source">
                {current.path}
                {fileDirty(current) && <span className="ml-2 text-muted-foreground">{t('unsavedMark')}</span>}
              </Label>
              {current.binary ? (
                <div className="flex h-[28rem] items-center justify-center rounded-md border border-input bg-muted/40 text-sm text-muted-foreground">
                  {t('binary', { count: String(current.bytes.length) })}
                </div>
              ) : (
                <textarea
                  id="fn-source"
                  value={current.text}
                  onChange={(e) => editText(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  aria-describedby="fn-source-help"
                  className="h-[28rem] w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-mono-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t('selectFile')}</p>
          )}
          <p id="fn-source-help" className="text-sm text-muted-foreground">
            {t.rich('help', { code: (c) => <code className="font-mono text-mono-sm">{c}</code> })}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={() => void deploy()} disabled={deploying || !entryOk || files.some((f) => !f.binary && isEntrypointPath(f.path) && f.text.trim() === '')}>
          {deploying ? <Loader2 className="animate-spin" aria-hidden /> : <Rocket aria-hidden />} {t('deploy')}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} className="size-4 rounded border-input" />
          {t('activate')}
        </label>
        {dirty && <span className="text-sm text-muted-foreground">{t('unsaved')}</span>}
        {!entryOk && <span className="text-sm text-danger-text">{t('addEntrypoint')}</span>}
      </div>
      <div aria-live="polite" className="flex flex-col gap-3">
        {deployError !== null && (
          <Alert variant="danger" title={t('deployFailed')}>
            {errorText(deployError.failure, tErrors, { fallback: t('deployFailed') })}
          </Alert>
        )}
        {result && (
          <div className="flex flex-col gap-2 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t('version', { version: String(result.version.number) })}</span>
              <Badge variant={result.version.status === 'READY' ? 'success' : result.version.status === 'FAILED' ? 'danger' : 'info'}>
                {result.version.status === 'READY' ? t('built') : result.version.status === 'FAILED' ? t('buildFailed') : result.version.status}
              </Badge>
              {result.version.status === 'READY' && (
                <span className="text-sm text-muted-foreground">{result.version.active ? t('active') : t('notActive')}</span>
              )}
            </div>
            <h3 className="text-sm font-medium">{t('buildLog')}</h3>
            <pre className="max-h-72 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-mono-sm whitespace-pre-wrap" tabIndex={0} aria-label={t('buildLog')}>
              {result.version.buildLog?.trim() || t('emptyLog')}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
