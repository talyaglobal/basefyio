import { LocaleAnchor } from "@/ui/locale-link";
import type { ReactNode } from "react";
import { Prose } from "@/ui/prose";
import { ProseTable } from "@/ui/prose-table";

/**
 * A small, safe Markdown renderer for the posting's sections. The text comes from the API and is
 * never trusted: it is parsed here into React elements (so it is escaped, never injected as HTML),
 * raw HTML is shown as text, and only http, https, mailto and same-site links survive. It is not
 * MDX: braces and imports in a posting are plain characters.
 *
 * Supported: paragraphs, "-", "*" and "1." lists, "###" headings (shown as h3/h4), blockquotes,
 * fenced code, **bold**, *italic*, `code` and [links](https://example.com).
 */

type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; level: 3 | 4; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string }
  | { kind: "hr" }
  | { kind: "table"; head: string[]; rows: string[][] };

const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const MAX_LENGTH = 20_000;

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

export function parseBlocks(source: string): Block[] {
  const lines = source.slice(0, MAX_LENGTH).replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) && !para.length) {
      blocks.push({ kind: "hr" });
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "h", level: heading[1].length <= 3 ? 3 : 4, text: heading[2] });
      continue;
    }
    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    if (bullet || ordered) {
      flush();
      const kind = bullet ? "ul" : "ol";
      const re = bullet ? BULLET : ORDERED;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = re.exec(lines[i]);
        if (m) items.push(m[1]);
        else if (/^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
      }
      i--;
      blocks.push({ kind, items });
      continue;
    }
    if (/^\s{0,3}>\s?/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s{0,3}>\s?/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
      i--;
      blocks.push({ kind: "quote", text: quote.join(" ") });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** A link target that is safe to put in an href, or null. */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^\/(?!\/)/.test(href) || href.startsWith("#")) return href;
  try {
    const url = new URL(href);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

const INLINE = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*(?!\s)(.+?)\*|(?<![\w])_(?!\s)(.+?)_(?![\w])/g;

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${n++}`;
    if (m[1] ?? m[2]) out.push(<strong key={key}>{inline(m[1] ?? m[2], key)}</strong>);
    else if (m[3]) out.push(<code key={key}>{m[3]}</code>);
    else if (m[4]) {
      const href = safeHref(m[5]);
      if (!href) out.push(m[4]);
      else if (href.startsWith("/") || href.startsWith("#")) out.push(<LocaleAnchor key={key} href={href}>{inline(m[4], key)}</LocaleAnchor>);
      else
        out.push(
          <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {inline(m[4], key)}
          </a>,
        );
    } else out.push(<em key={key}>{inline(m[6] ?? m[7], key)}</em>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** `sectionHeadings`: "#" to "###" render as h2 (a page whose own title is the h1, such as a release). */
export function PostingMarkdown({ source, className, sectionHeadings = false }: { source: string; className?: string; sectionHeadings?: boolean }) {
  const blocks = parseBlocks(source);
  return (
    <Prose size="lg" className={className}>
      {blocks.map((b, i) => {
        const key = `b${i}`;
        switch (b.kind) {
          case "p":
            return <p key={key}>{inline(b.text, key)}</p>;
          case "h":
            if (sectionHeadings && b.level === 3) return <h2 key={key}>{inline(b.text, key)}</h2>;
            return b.level === 3 ? <h3 key={key}>{inline(b.text, key)}</h3> : <h4 key={key}>{inline(b.text, key)}</h4>;
          case "ul":
            return (
              <ul key={key}>
                {b.items.map((t, j) => (
                  <li key={j}>{inline(t, `${key}-${j}`)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key}>
                {b.items.map((t, j) => (
                  <li key={j}>{inline(t, `${key}-${j}`)}</li>
                ))}
              </ol>
            );
          case "quote":
            return <blockquote key={key}>{inline(b.text, key)}</blockquote>;
          case "hr":
            return <hr key={key} />;
          case "table":
            return (
              <ProseTable key={key}>
                <thead>
                  <tr>
                    {b.head.map((c, j) => (
                      <th key={j} scope="col">{inline(c, `${key}-h${j}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) => (
                        <td key={k}>{inline(c, `${key}-${j}-${k}`)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </ProseTable>
            );
          case "code":
            return (
              <pre key={key} tabIndex={0}>
                <code>{b.text}</code>
              </pre>
            );
        }
      })}
    </Prose>
  );
}
