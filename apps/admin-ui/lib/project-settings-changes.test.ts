import { describe, expect, it } from 'vitest';
import {
  baseFor,
  changedSettings,
  draftFromProject,
  keepMine,
  remoteChangedFields,
  syncWithProject,
  takeNewValues,
} from './project-settings-changes';
import type { Project } from './types';

const project = {
  id: 'p1',
  name: 'Shop',
  description: null,
  folderId: 'f1',
  tags: [{ tag: { id: 'a' } }, { tag: { id: 'b' } }],
} as unknown as Project;

describe('project settings save', () => {
  it('sends only the changed fields, with the loaded value of each as base', () => {
    const changes = changedSettings(project, { name: 'Shop 2', description: null, folderId: 'f1', tagIds: ['b', 'a'] });
    expect(changes).toEqual({ name: 'Shop 2' });
    expect(baseFor(project, changes)).toEqual({ name: 'Shop' });
  });

  it('carries the loaded folder, description and tag set as base', () => {
    const changes = changedSettings(project, { name: 'Shop', description: 'hi', folderId: null, tagIds: ['a'] });
    expect(changes).toEqual({ description: 'hi', folderId: null, tags: ['a'] });
    expect(baseFor(project, changes)).toEqual({ description: null, folderId: 'f1', tags: ['a', 'b'] });
  });

  it('has an empty base when nothing changed', () => {
    expect(baseFor(project, {})).toEqual({});
  });
});

describe('live update under an unsaved form (#626)', () => {
  const other = (patch: Record<string, unknown>) => ({ ...project, ...patch }) as unknown as Project;

  it('keeps an edited description when the other tab saved a different one, and flags it', () => {
    const draft = { ...draftFromProject(project), description: 'mine' };
    const incoming = other({ description: 'theirs' });
    const next = syncWithProject(project, incoming, draft);
    expect(next.draft.description).toBe('mine');
    // the base stays what the form loaded, so a save is still refused with 409 until the user chooses
    expect(next.loaded.description).toBeNull();
    expect(remoteChangedFields(next.loaded, incoming)).toEqual(['description']);
  });

  it('lets untouched fields follow the new project', () => {
    const draft = { ...draftFromProject(project), description: 'mine' };
    const incoming = other({ name: 'Renamed', description: 'theirs' });
    const next = syncWithProject(project, incoming, draft);
    expect(next.draft.name).toBe('Renamed');
    expect(next.loaded.name).toBe('Renamed');
    expect(changedSettings(next.loaded, { name: next.draft.name, description: 'mine', folderId: 'f1', tagIds: ['a', 'b'] })).toEqual({
      description: 'mine',
    });
  });

  it('does not flag a field the other side set to the same value', () => {
    const draft = { ...draftFromProject(project), description: 'same' };
    const incoming = other({ description: 'same' });
    const next = syncWithProject(project, incoming, draft);
    expect(next.draft.description).toBe('same');
    expect(remoteChangedFields(next.loaded, incoming)).toEqual([]);
  });

  it('changes nothing when a refetch brings the same values', () => {
    const draft = { ...draftFromProject(project), description: 'mine' };
    const next = syncWithProject(project, other({}), draft);
    expect(next.draft).toEqual(draft);
    expect(remoteChangedFields(next.loaded, other({}))).toEqual([]);
  });

  it('keep mine rebases the base onto the new value; use new takes it into the draft', () => {
    const draft = { ...draftFromProject(project), description: 'mine' };
    const incoming = other({ description: 'theirs' });
    const { loaded } = syncWithProject(project, incoming, draft);
    expect(keepMine(loaded, incoming, ['description']).description).toBe('theirs');
    const used = takeNewValues(loaded, incoming, draft, ['description']);
    expect(used.draft.description).toBe('theirs');
    expect(used.loaded.description).toBe('theirs');
  });
});
