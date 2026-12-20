import { describe, expect, it } from 'vitest';
import { checkRename } from '../storage-rename';

describe('checkRename (feedback #89)', () => {
  it('keeps the file in its folder', () => {
    expect(checkRename('docs/a.pdf', ' b.pdf ', ['docs/a.pdf'])).toEqual({ ok: true, destination: 'docs/b.pdf' });
    expect(checkRename('a.pdf', 'b.pdf', ['a.pdf'])).toEqual({ ok: true, destination: 'b.pdf' });
  });

  it('rejects empty, unchanged, path-like and clashing names', () => {
    expect(checkRename('a.pdf', '  ', [])).toMatchObject({ ok: false });
    expect(checkRename('a.pdf', 'a.pdf', [])).toMatchObject({ ok: false });
    expect(checkRename('a.pdf', 'x/b.pdf', [])).toMatchObject({ ok: false });
    expect(checkRename('a.pdf', '..', [])).toMatchObject({ ok: false });
    const clash = checkRename('docs/a.pdf', 'b.pdf', ['docs/a.pdf', 'docs/b.pdf']);
    expect(clash).toMatchObject({ ok: false });
  });

  it('rejects ? # < > : * | \\ and control characters (#602)', () => {
    for (const bad of ['bad?<>.png', 'a#b.png', 'a:b.png', 'a*b.png', 'a|b.png', 'a\\b.png', 'a\u0007b.png']) {
      expect(checkRename('a.pdf', bad, [])).toMatchObject({ ok: false });
    }
    expect(checkRename('a.pdf', 'ok name (1).pdf', [])).toMatchObject({ ok: true });
  });
});
