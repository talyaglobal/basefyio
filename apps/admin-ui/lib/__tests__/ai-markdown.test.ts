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
});
