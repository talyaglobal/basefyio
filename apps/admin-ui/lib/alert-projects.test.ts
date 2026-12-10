import { describe, expect, it } from 'vitest';
import { alertProjectHref, alertProjects } from './alert-projects';

describe('alertProjects', () => {
  it('reads name, falling back to the slug for older alerts', () => {
    expect(
      alertProjects({ projects: [{ id: '1', name: 'Shop', slug: 'shop' }, { id: '2', slug: 'old-one' }] }),
    ).toEqual([
      { id: '1', label: 'Shop' },
      { id: '2', label: 'old-one' },
    ]);
  });

  it('yields nothing for metadata of another shape', () => {
    for (const m of [null, undefined, 'x', {}, { projects: 'x' }, { projects: [null, { slug: 'no-id' }] }]) {
      expect(alertProjects(m)).toEqual([]);
    }
  });

  it('links to the console project page', () => {
    expect(alertProjectHref('abc-1')).toBe('/console/projects/abc-1');
  });
});
