/** Projects this tab is moving to trash. The project's own "deleted" realtime event reaches this tab too, and it must not announce it a second time. */
const trashedHere = new Set<string>();

export function movedToTrashHere(projectId: string): boolean {
  return trashedHere.has(projectId);
}

/** Called before the request; `false` takes it back when the request failed. */
export function markMovedToTrash(projectId: string, moving: boolean): void {
  if (moving) trashedHere.add(projectId);
  else trashedHere.delete(projectId);
}
