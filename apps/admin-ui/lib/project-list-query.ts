/**
 * The project list keeps its folder, tag and sort selection in the query string (?folder=&tag=&sort=), so a
 * reload, a shared link and the back button return to the same view. Other params (status, filter, view) are
 * left alone. Defaults are never written, so an unfiltered list keeps a clean URL.
 */
export const PROJECT_SORT_VALUES = ['newest', 'oldest', 'name-asc', 'name-desc', 'size-desc', 'size-asc'] as const;
export type ProjectSortValue = (typeof PROJECT_SORT_VALUES)[number];
export const DEFAULT_PROJECT_SORT: ProjectSortValue = 'newest';

export interface ProjectListSelection {
  folder: string | 'all';
  tags: string[];
  sort: ProjectSortValue;
}

type ParamsLike = { get(name: string): string | null };

export function parseProjectListQuery(params: ParamsLike): ProjectListSelection {
  const folder = params.get('folder')?.trim() || 'all';
  const tags = (params.get('tag') ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const rawSort = params.get('sort');
  const sort = (PROJECT_SORT_VALUES as readonly string[]).includes(rawSort ?? '') ? (rawSort as ProjectSortValue) : DEFAULT_PROJECT_SORT;
  return { folder, tags: [...new Set(tags)], sort };
}

/** The query string (no leading "?") for the selection, merged into `current` so unrelated params survive. */
export function buildProjectListQuery(current: string, sel: ProjectListSelection): string {
  const p = new URLSearchParams(current);
  p.delete('folder');
  p.delete('tag');
  p.delete('sort');
  if (sel.folder !== 'all') p.set('folder', sel.folder);
  if (sel.tags.length > 0) p.set('tag', sel.tags.join(','));
  if (sel.sort !== DEFAULT_PROJECT_SORT) p.set('sort', sel.sort);
  return p.toString();
}

export function sameSelection(a: ProjectListSelection, b: ProjectListSelection): boolean {
  return a.folder === b.folder && a.sort === b.sort && a.tags.length === b.tags.length && a.tags.every((t, i) => t === b.tags[i]);
}

/** Drop folder / tag ids the loaded data does not know (stale or foreign link): they fall back silently to "all" / none. */
export function validateProjectListSelection(
  sel: ProjectListSelection,
  known: { folderIds: string[]; tagIds: string[] },
): ProjectListSelection {
  return {
    ...sel,
    folder: sel.folder === 'all' || known.folderIds.includes(sel.folder) ? sel.folder : 'all',
    tags: sel.tags.filter((t) => known.tagIds.includes(t)),
  };
}
