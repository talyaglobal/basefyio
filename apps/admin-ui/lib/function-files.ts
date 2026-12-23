/** Pure helpers for the multi-file editor of a function: path rules, binary detection, tree building. */
import { ENTRYPOINTS, isSafeArchivePath } from './functions-archive';

export const MAX_FILE_PATH_LENGTH = 255;

const BINARY_EXTENSIONS = new Set([
  'wasm', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'pdf', 'zip', 'gz', 'tar', 'br',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'wav', 'ogg', 'webm', 'bin', 'dat', 'sqlite', 'db', 'onnx',
]);

/**
 * Why a path cannot be used for a file, or null when it is fine. `existing` is the list of paths already in
 * the function (the file being renamed must not be in it).
 */
export function filePathProblem(path: string, existing: readonly string[] = []): string | null {
  if (!path) return 'Enter a file path.';
  if (path.length > MAX_FILE_PATH_LENGTH) return `The path is longer than ${MAX_FILE_PATH_LENGTH} characters.`;
  if (path.startsWith('/')) return 'The path must be relative: no leading "/".';
  if (path.includes('\\')) return 'Use "/" between folders, not "\\".';
  if (path.split('/').some((s) => s === '..')) return 'The path must not contain "..".';
  if (!isSafeArchivePath(path)) return 'The path has an empty or "." segment.';
  if (path.startsWith('_bf_')) return 'Paths starting with "_bf_" are reserved.';
  if (path === 'out' || path.startsWith('out/')) return 'The "out/" folder is reserved for build output.';
  if (existing.includes(path)) return `A file named "${path}" already exists.`;
  if (existing.some((p) => p.startsWith(`${path}/`))) return `"${path}" is already a folder.`;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    if (existing.includes(parts.slice(0, i).join('/'))) return `"${parts.slice(0, i).join('/')}" is a file, not a folder.`;
  }
  return null;
}

/** True when at least one accepted entrypoint is at the root of the list. */
export function hasEntrypoint(paths: readonly string[]): boolean {
  return paths.some((p) => (ENTRYPOINTS as readonly string[]).includes(p));
}

export function isEntrypointPath(path: string): boolean {
  return (ENTRYPOINTS as readonly string[]).includes(path);
}

/** Known binary extension, or bytes that are not valid UTF-8 (or contain NUL). */
export function isBinaryFile(path: string, data: Uint8Array): boolean {
  const dot = path.lastIndexOf('.');
  if (dot !== -1 && BINARY_EXTENSIONS.has(path.slice(dot + 1).toLowerCase())) return true;
  if (data.includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return false;
  } catch {
    return true;
  }
}

export type TreeNode =
  | { kind: 'dir'; name: string; path: string; children: TreeNode[] }
  | { kind: 'file'; name: string; path: string };

/** Nest flat paths by folder: folders first, then files, each sorted by name. */
export function buildFileTree(paths: readonly string[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const full of [...paths].sort()) {
    const parts = full.split('/');
    let level = root;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/');
      if (i === parts.length - 1) {
        level.push({ kind: 'file', name, path });
        return;
      }
      let dir = level.find((n): n is Extract<TreeNode, { kind: 'dir' }> => n.kind === 'dir' && n.name === name);
      if (!dir) {
        dir = { kind: 'dir', name, path, children: [] };
        level.push(dir);
      }
      level = dir.children;
    });
  }
  const order = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
    for (const n of nodes) if (n.kind === 'dir') order(n.children);
  };
  order(root);
  return root;
}

/** Text per path; null for a binary file, which the editor never changes. */
export type FilesSnapshot = ReadonlyMap<string, string | null>;

/** Whether the open files differ from a snapshot: another text, or a file added, renamed or removed. */
export function filesDiffer(files: ReadonlyArray<{ path: string; binary: boolean; text: string }>, snapshot: FilesSnapshot): boolean {
  if (files.length !== snapshot.size) return true;
  return files.some((f) => !snapshot.has(f.path) || (!f.binary && snapshot.get(f.path) !== f.text));
}

/**
 * What the editor does when another version became the active one: nothing when it already holds that version, load
 * it when nothing was typed, and otherwise only say so, because loading would replace unsaved work.
 */
export function onActiveVersionChange(active: number | null, open: number | null, edited: boolean): 'keep' | 'load' | 'tell' {
  if (active == null || active === open) return 'keep';
  return edited ? 'tell' : 'load';
}
