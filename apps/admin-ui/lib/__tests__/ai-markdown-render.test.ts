import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from '../../components/ai-markdown';
import { parseMarkdown } from '../ai-markdown';

const render = (md: string) =>
  renderToStaticMarkup(
    React.createElement(MarkdownView, {
      blocks: parseMarkdown(md),
      renderCode: (b, _i, key) => React.createElement('pre', { key }, b.v),
    }),
  );

describe('AI panel markdown rendering (XSS)', () => {
  it('escapes HTML the model writes instead of rendering it', () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n**<iframe src=javascript:alert(1)>**');
    expect(html).not.toMatch(/<script|<img|<iframe/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('renders only http(s) links, opening in a new tab without opener or referrer', () => {
    const html = render('[ok](https://basefyio.com) [bad](javascript:alert(1)) [data](data:text/html,x)');
    expect(html).toContain('href="https://basefyio.com"');
    expect(html).toMatch(/rel="noopener noreferrer[^"]*"/);
    expect(html).toContain('target="_blank"');
    expect(html).not.toMatch(/javascript:|data:text/i);
    expect((html.match(/<a /g) ?? []).length).toBe(1);
  });

  it('keeps code fences and table cells as text', () => {
    const html = render('```html\n<script>x()</script>\n```\n\n| a |\n| --- |\n| <b onclick=x>y</b> |');
    expect(html).not.toMatch(/<script|<b /);
    expect(html).toContain('&lt;script&gt;x()&lt;/script&gt;');
    expect(html).toContain('<table');
  });
});
