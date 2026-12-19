import { describe, expect, it } from 'vitest';
import { baseFor, changedSettings } from './project-settings-changes';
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
