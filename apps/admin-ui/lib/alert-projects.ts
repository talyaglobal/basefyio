/** The projects a platform alert is about, read from its stored metadata. */
export interface AlertProject {
  id: string;
  label: string;
}

/** Console address of one project. */
export const alertProjectHref = (id: string) => `/console/projects/${encodeURIComponent(id)}`;

/**
 * Metadata is free-form JSON and differs per alert kind: anything that is not a
 * `projects` list of `{ id, name?, slug? }` yields nothing. Alerts raised before
 * names were stored fall back to the slug.
 */
export function alertProjects(metadata: unknown): AlertProject[] {
  const list = (metadata as { projects?: unknown } | null | undefined)?.projects;
  if (!Array.isArray(list)) return [];
  return list.flatMap((p: { id?: unknown; name?: unknown; slug?: unknown } | null) => {
    if (!p || typeof p.id !== 'string' || !p.id) return [];
    const label = [p.name, p.slug].find((v): v is string => typeof v === 'string' && v !== '');
    return [{ id: p.id, label: label ?? p.id }];
  });
}
