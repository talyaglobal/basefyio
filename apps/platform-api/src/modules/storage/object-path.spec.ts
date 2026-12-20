import { assertWritableObjectPath, isSafeObjectPath, isWritableObjectPath, objectPathRule } from './object-path';

describe('reserved characters in new object names (#602)', () => {
  afterEach(() => {
    delete process.env.STORAGE_STRICT_OBJECT_NAMES;
  });

  it('is off by default: such names stay writable and readable', () => {
    expect(isWritableObjectPath('docs/a:b#c?.png')).toBe(true);
    expect(isSafeObjectPath('docs/a:b#c?.png')).toBe(true);
    expect(objectPathRule()).not.toContain('control characters');
  });

  it('refuses ? # < > : * | and control characters when STORAGE_STRICT_OBJECT_NAMES=1', () => {
    process.env.STORAGE_STRICT_OBJECT_NAMES = '1';
    for (const name of ['bad?.png', 'a#b', '<x>.png', 'a:b', 'a*b', 'a|b', 'a\u0007b', 'a\tb', 'dir/bad?<>.png']) {
      expect(isWritableObjectPath(name)).toBe(false);
      expect(() => assertWritableObjectPath(name)).toThrow(/must not contain any of \? # < > : \* \|/);
    }
    expect(isWritableObjectPath('docs/ok name-1_(2).png')).toBe(true);
  });

  it('never affects reading, moving or deleting an existing key', () => {
    process.env.STORAGE_STRICT_OBJECT_NAMES = '1';
    expect(isSafeObjectPath('legacy/bad?<>.png')).toBe(true);
  });
});
