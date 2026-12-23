import { assertObjectPath, assertWritableObjectPath, hasEncodedTraversal, isSafeObjectPath, isWritableObjectPath, objectPathRule } from './object-path';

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

describe('percent-encoded dot segments and backslashes in new keys (#575)', () => {
  it('refuses a new key whose decoded form has a "." or ".." segment', () => {
    for (const k of ['%2e%2e/e.txt', '%2E%2E/e.txt', 'a/%2e%2e/b.txt', 'a/%2e/b.txt', '.%2e/x', '%2e./x', 'a/%2e%2e', 'a%2f..%2fb']) {
      expect(isWritableObjectPath(k)).toBe(false);
      expect(() => assertWritableObjectPath(k)).toThrow(/percent-encoded/);
    }
  });

  it('refuses double- and triple-encoded forms', () => {
    for (const k of ['%252e%252e/e.txt', '%25252e%25252e/e.txt', 'a/%252e/b']) expect(isWritableObjectPath(k)).toBe(false);
  });

  it('refuses a percent-encoded backslash or NUL', () => {
    for (const k of ['a%5cb.txt', 'a%5Cb.txt', '%255cx', 'a%00b']) expect(isWritableObjectPath(k)).toBe(false);
  });

  it('tolerates malformed sequences and ordinary percent signs', () => {
    expect(hasEncodedTraversal('100%.png')).toBe(false);
    expect(hasEncodedTraversal('a%zzb/%2')).toBe(false);
    expect(isWritableObjectPath('report%20final.pdf')).toBe(true);
    expect(isWritableObjectPath('100%25.png')).toBe(true);
    expect(isWritableObjectPath('a%2eb.txt')).toBe(true); // decodes to a.b.txt: no dot segment
    expect(isWritableObjectPath('dir/file.v1.txt')).toBe(true);
  });

  it('keeps an existing key with that spelling readable, movable and deletable', () => {
    expect(isSafeObjectPath('%2e%2e/e.txt')).toBe(true);
    expect(() => assertObjectPath('%2e%2e/e.txt')).not.toThrow();
  });
});
