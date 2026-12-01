'use client';

/**
 * Renders the tree from lib/ai-markdown.ts as React elements (#161, ai_panel_v2).
 * There is no dangerouslySetInnerHTML anywhere on this path: every piece of
 * text the model wrote ends up as a text node.
 */

import React from 'react';
import { cn } from '@/lib/utils';
import type { Block, Inline } from '@/lib/ai-markdown';

function InlineView({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            return <React.Fragment key={i}>{n.v}</React.Fragment>;
          case 'br':
            return <br key={i} />;
          case 'code':
            return (
              <code key={i} className="rounded bg-background/70 px-1 py-0.5 font-mono text-[10.5px] break-words">
                {n.v}
              </code>
            );
          case 'strong':
            return <strong key={i} className="font-semibold"><InlineView nodes={n.c} /></strong>;
          case 'em':
            return <em key={i}><InlineView nodes={n.c} /></em>;
          case 'del':
            return <del key={i}><InlineView nodes={n.c} /></del>;
          case 'link':
            return (
              <a
                key={i}
                href={n.href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="text-primary underline underline-offset-2 break-all"
              >
                <InlineView nodes={n.c} />
              </a>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

const HEADING_CLASS: Record<number, string> = {
  1: 'text-sm font-semibold',
  2: 'text-[13px] font-semibold',
  3: 'text-xs font-semibold',
  4: 'text-xs font-semibold',
  5: 'text-xs font-medium',
  6: 'text-xs font-medium text-muted-foreground',
};

/** A fenced code block, with its position among the reply's SQL blocks when it is SQL. */
export type CodeRenderer = (block: Extract<Block, { t: 'code' }>, sqlIndex: number | null, key: string) => React.ReactNode;

export function MarkdownTable({ block }: { block: Extract<Block, { t: 'table' }> }) {
  return (
    <div className="w-full overflow-x-auto rounded-lg border bg-background">
      <table className="w-full border-collapse text-[11px]">
        <thead className="bg-muted/60">
          <tr>
            {block.head.map((h, k) => (
              <th
                key={k}
                className="border-b px-2 py-1 font-semibold whitespace-nowrap"
                style={{ textAlign: block.align[k] ?? 'left' }}
              >
                <InlineView nodes={h} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r, ri) => (
            <tr key={ri} className="border-b last:border-b-0 even:bg-muted/20">
              {r.map((c, k) => (
                <td
                  key={k}
                  className="px-2 py-1 align-top font-mono text-[10.5px] max-w-[240px] break-words"
                  style={{ textAlign: block.align[k] ?? 'left' }}
                >
                  <InlineView nodes={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MarkdownView({
  blocks,
  renderCode,
  className,
}: {
  blocks: Block[];
  renderCode: CodeRenderer;
  className?: string;
}) {
  let sqlCounter = 0;
  const render = (bs: Block[], prefix: string): React.ReactNode[] =>
    bs.map((b, i) => {
      const key = `${prefix}${i}`;
      switch (b.t) {
        case 'heading': {
          const Tag = `h${b.level}` as 'h1';
          return (
            <Tag key={key} className={cn(HEADING_CLASS[b.level], 'leading-snug pt-1')}>
              <InlineView nodes={b.c} />
            </Tag>
          );
        }
        case 'paragraph':
          return (
            <p key={key} className="break-words">
              <InlineView nodes={b.c} />
            </p>
          );
        case 'code': {
          const sqlIndex = b.lang === 'sql' && b.v.trim() ? sqlCounter++ : null;
          return <React.Fragment key={key}>{renderCode(b, sqlIndex, key)}</React.Fragment>;
        }
        case 'list': {
          const items = b.items.map((it, k) => (
            <li key={k} className="break-words">
              <InlineView nodes={it} />
            </li>
          ));
          return b.ordered ? (
            <ol key={key} start={b.start} className="list-decimal space-y-0.5 pl-5">{items}</ol>
          ) : (
            <ul key={key} className="list-disc space-y-0.5 pl-5">{items}</ul>
          );
        }
        case 'quote':
          return (
            <blockquote key={key} className="border-l-2 border-border pl-2.5 text-muted-foreground space-y-1.5">
              {render(b.c, `${key}.`)}
            </blockquote>
          );
        case 'table':
          return <MarkdownTable key={key} block={b} />;
        case 'hr':
          return <hr key={key} className="border-border" />;
        default:
          return null;
      }
    });
  return <div className={cn('space-y-2', className)}>{render(blocks, '')}</div>;
}
