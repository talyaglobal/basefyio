import { describe, expect, it } from 'vitest';
import {
  buildProjectListQuery,
  parseProjectListQuery,
  sameSelection,
  validateProjectListSelection,
} from '../project-list-query';

const q = (s: string) => parseProjectListQuery(new URLSearchParams(s));

describe('project list query (#85)', () => {
  it('reads folder, tags and sort', () => {
    expect(q('folder=f1&tag=a,b&sort=name-asc')).toEqual({ folder: 'f1', tags: ['a', 'b'], sort: 'name-asc' });
  });

  it('falls back to defaults for missing or unknown values', () => {
    expect(q('')).toEqual({ folder: 'all', tags: [], sort: 'newest' });
    expect(q('sort=bogus&tag=,,a,a')).toEqual({ folder: 'all', tags: ['a'], sort: 'newest' });
  });

  it('writes only non-default values and keeps unrelated params', () => {
    expect(buildProjectListQuery('', { folder: 'all', tags: [], sort: 'newest' })).toBe('');
    expect(buildProjectListQuery('status=ACTIVE&view=trash', { folder: 'f1', tags: ['a', 'b'], sort: 'oldest' })).toBe(
      'status=ACTIVE&view=trash&folder=f1&tag=a%2Cb&sort=oldest',
    );
  });

  it('removes params that went back to the default', () => {
    expect(buildProjectListQuery('folder=f1&sort=oldest&status=ACTIVE', { folder: 'all', tags: [], sort: 'newest' })).toBe('status=ACTIVE');
  });

  it('round-trips through the query string', () => {
    const sel = { folder: 'f1', tags: ['t1', 't2'], sort: 'size-desc' as const };
    expect(q(buildProjectListQuery('', sel))).toEqual(sel);
    expect(sameSelection(q(buildProjectListQuery('', sel)), sel)).toBe(true);
  });

  it('drops unknown folder and tag ids silently', () => {
    expect(validateProjectListSelection({ folder: 'gone', tags: ['t1', 'x'], sort: 'oldest' }, { folderIds: ['f1'], tagIds: ['t1'] })).toEqual({
      folder: 'all',
      tags: ['t1'],
      sort: 'oldest',
    });
  });
});
