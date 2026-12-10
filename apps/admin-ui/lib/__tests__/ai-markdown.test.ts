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

  it('keeps only http(s) and mailto links', () => {
    expect(safeHref('https://basefyio.com')).toBe('https://basefyio.com');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    const [link] = parseInline('[x](javascript:alert(1))');
    expect(link.t).not.toBe('link');
  });

  it('does not italicise snake_case names', () => {
    expect(parseInline('user_id and owner_id')).toEqual([{ t: 'text', v: 'user_id and owner_id' }]);
  });
});
