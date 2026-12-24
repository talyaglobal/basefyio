import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown, resultTableMarkdown, safeHref, sqlBlocksOf } from '../ai-markdown';

describe('AI panel markdown (#161 stage 2)', () => {
  it('reads a ### heading that follows a code block as a heading, not raw text', () => {
    const blocks = parseMarkdown('Here:\n```sql\nSELECT 1;\n```\n### Next steps\n- one\n- two');
    expect(blocks.map((b) => b.t)).toEqual(['paragraph', 'code', 'heading', 'list']);
    const heading = blocks[2];
    expect(heading.t === 'heading' && heading.level).toBe(3);
  });

  it('keeps a whole reply in one block list (no split per fenced block)', () => {
    const blocks = parseMarkdown('Intro\n```sql\nSELECT 1;\n```\nMiddle\n```sql\nSELECT 2;\n```\nEnd');
    expect(blocks.map((b) => b.t)).toEqual(['paragraph', 'code', 'paragraph', 'code', 'paragraph']);
    expect(sqlBlocksOf(blocks)).toEqual(['SELECT 1;', 'SELECT 2;']);
  });

  it('marks an unclosed fence (a reply still streaming) as not closed', () => {
    const [code] = parseMarkdown('```sql\nSELECT * FROM t');
    expect(code).toMatchObject({ t: 'code', lang: 'sql', closed: false, v: 'SELECT * FROM t' });
  });

  it('parses pipe tables', () => {
    const [table] = parseMarkdown('| a | b |\n| --- | ---: |\n| 1 | 2 |');
    expect(table.t).toBe('table');
    if (table.t !== 'table') return;
    expect(table.rows).toHaveLength(1);
    expect(table.align).toEqual([null, 'right']);
  });

  it('turns a result set into a table that escapes cell markup and caps rows', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: i, name: i === 0 ? 'a|b *x*' : 'n' }));
    const md = resultTableMarkdown(rows, [{ name: 'id' }, { name: 'name' }]);
    const blocks = parseMarkdown(md);
    expect(blocks[0].t).toBe('table');
    if (blocks[0].t !== 'table') return;
    expect(blocks[0].rows).toHaveLength(20);
    // The pipe and the asterisks stay text: one cell, no emphasis node.
    expect(blocks[0].rows[0][1]).toEqual([{ t: 'text', v: 'a|b *x*' }]);
    expect(md).toContain('first 20 of 25 rows shown');
  });

  it('keeps only absolute http(s) links', () => {
    expect(safeHref('https://basefyio.com')).toBe('https://basefyio.com');
    expect(safeHref('http://example.com/a?b=1')).toBe('http://example.com/a?b=1');
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'mailto:a@b.c',
      '//evil.example',
      '/dashboard',
      'https://a.example/"onmouseover="alert(1)',
      "https://a.example/'x",
      'https://a.example/<x>',
      'https://a b.example',
    ]) {
      expect(safeHref(bad)).toBeNull();
    }
    const [link] = parseInline('[x](javascript:alert(1))');
    expect(link.t).not.toBe('link');
    expect(parseInline('[x](mailto:a@b.c)').some((n) => n.t === 'link')).toBe(false);
  });

  it('keeps raw HTML in model output as text, never as markup', () => {
    const blocks = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n# <b>t</b>');
    expect(blocks).toEqual([
      { t: 'paragraph', c: [{ t: 'text', v: '<script>alert(1)</script>' }] },
      { t: 'paragraph', c: [{ t: 'text', v: '<img src=x onerror=alert(1)>' }] },
      { t: 'heading', level: 1, c: [{ t: 'text', v: '<b>t</b>' }] },
    ]);
  });

  it('turns bare https URLs into links and leaves other schemes as text', () => {
    expect(parseInline('see https://basefyio.com/docs.')).toEqual([
      { t: 'text', v: 'see ' },
      { t: 'link', href: 'https://basefyio.com/docs', c: [{ t: 'text', v: 'https://basefyio.com/docs' }] },
      { t: 'text', v: '.' },
    ]);
    expect(parseInline('javascript:alert(1)')).toEqual([{ t: 'text', v: 'javascript:alert(1)' }]);
  });

  it('parses headings, nested inline marks, ordered lists and fenced code with a language', () => {
    const blocks = parseMarkdown('## Steps\n\n1. **Create** `users`\n2. Add *index*\n\n```ts\nconst a = 1;\n```');
    expect(blocks[0]).toEqual({ t: 'heading', level: 2, c: [{ t: 'text', v: 'Steps' }] });
    expect(blocks[1]).toEqual({
      t: 'list',
      ordered: true,
      start: 1,
      items: [
        [{ t: 'strong', c: [{ t: 'text', v: 'Create' }] }, { t: 'text', v: ' ' }, { t: 'code', v: 'users' }],
        [{ t: 'text', v: 'Add ' }, { t: 'em', c: [{ t: 'text', v: 'index' }] }],
      ],
    });
    expect(blocks[2]).toEqual({ t: 'code', lang: 'ts', v: 'const a = 1;', closed: true });
  });

  it('does not italicise snake_case names', () => {
    expect(parseInline('user_id and owner_id')).toEqual([{ t: 'text', v: 'user_id and owner_id' }]);
  });

  it('parses adversarial replies in linear time (200 KB takes about twice 100 KB, never seconds)', () => {
    // Wall-clock limits alone are flaky on shared CI runners; the ratio catches quadratic
    // behaviour (it would be ~4x), the absolute ceiling catches anything pathological.
    const cases: [string, (n: number) => string][] = [
      ['unclosed strong', (n) => '**a '.repeat(n / 4)],
      ['backtick runs', (n) => '`' + 'a `'.repeat(n / 3)],
      ['unclosed del', (n) => '~~x '.repeat(n / 4)],
      ['unclosed links on one line', (n) => '[a'.repeat(n / 2)],
      ['link targets cut far away', (n) => '[a](b'.repeat(n / 5) + ' )'],
      ['url-like words', (n) => 'ahttp://x'.repeat(n / 9)],
      ['heading of spaces', (n) => '# ' + ' '.repeat(n) + 'x'],
      ['fence of spaces', (n) => '```' + ' '.repeat(n) + 'x'],
      ['table-like spaces', (n) => '|' + ' '.repeat(n / 2) + 'x\n|' + ' '.repeat(n / 2) + 'x'],
      ['rule-like list', (n) => '- ' + '- '.repeat(n / 2) + 'x'],
      ['unclosed em', (n) => '*a '.repeat(n / 3)],
      ['unclosed underscores', (n) => '__a '.repeat(n / 4)],
      ['long code block', (n) => 'x\n```\n' + 'code   \n'.repeat(n / 8)],
    ];
    const time = (src: string) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        parseMarkdown(src);
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    for (const [name, make] of cases) {
      let small = time(make(100_000));
      let large = time(make(200_000));
      // A busy machine can slow one of the two down. Quadratic parsing misses the limit every time.
      for (let again = 0; again < 4 && large >= 4 * small + 25; again++) {
        small = time(make(100_000));
        large = time(make(200_000));
      }
      expect(large, `${name}: ${large.toFixed(1)} ms`).toBeLessThan(2_000);
      expect(large, `${name}: ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(4 * small + 25);
    }
  });

  it('keeps inline behaviour for the common cases', () => {
    expect(parseInline('a **b** and __c__ ~~d~~ `e` *f* _g_')).toEqual([
      { t: 'text', v: 'a ' },
      { t: 'strong', c: [{ t: 'text', v: 'b' }] },
      { t: 'text', v: ' and ' },
      { t: 'strong', c: [{ t: 'text', v: 'c' }] },
      { t: 'text', v: ' ' },
      { t: 'del', c: [{ t: 'text', v: 'd' }] },
      { t: 'text', v: ' ' },
      { t: 'code', v: 'e' },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'f' }] },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'g' }] },
    ]);
    // A failed search for one marker does not stop a later, closed pair of another kind.
    expect(parseInline('**open `code` and ~~gone~~')).toEqual([
      { t: 'text', v: '**open ' },
      { t: 'code', v: 'code' },
      { t: 'text', v: ' and ' },
      { t: 'del', c: [{ t: 'text', v: 'gone' }] },
    ]);
    expect(parseInline('[a](https://x.example/a) [b](https://y.example) [no](x y)')).toEqual([
      { t: 'link', href: 'https://x.example/a', c: [{ t: 'text', v: 'a' }] },
      { t: 'text', v: ' ' },
      { t: 'link', href: 'https://y.example', c: [{ t: 'text', v: 'b' }] },
      { t: 'text', v: ' [no](x y)' },
    ]);
    expect(parseInline('`` a ` b ``')).toEqual([{ t: 'code', v: 'a ` b' }]);
  });

  it('reads headings, rules and fences without regex backtracking', () => {
    expect(parseMarkdown('## Title ##')).toEqual([{ t: 'heading', level: 2, c: [{ t: 'text', v: 'Title' }] }]);
    expect(parseMarkdown('# C#')).toEqual([{ t: 'heading', level: 1, c: [{ t: 'text', v: 'C#' }] }]);
    expect(parseMarkdown('- - -')).toEqual([{ t: 'hr' }]);
    expect(parseMarkdown('***')).toEqual([{ t: 'hr' }]);
    expect(parseMarkdown('~~~ SQL \nselect 1\n~~~')).toEqual([{ t: 'code', lang: 'sql', v: 'select 1', closed: true }]);
    expect(parseMarkdown('```not a lang```').map((b) => b.t)).toEqual(['paragraph']);
    expect(parseMarkdown('| a | b |\n|:--|--:|\n| 1 | 2 |')[0]).toMatchObject({ t: 'table', align: ['left', 'right'] });
  });
});
