/*
 * The two small tree passes the docs pipeline needs, written without helper packages.
 *
 * remarkDocs:  keeps a fenced block's meta string (```ts title="x" {2-3}) as data-meta on the
 *              code element, and turns a trailing "\{#some-id\}" on a heading into its id.
 * rehypeToc:   gives every h2 and h3 an id (the explicit one, or a slug of its text, made unique)
 *              and records them for the "On this page" rail.
 */

interface Node {
  type: string;
  value?: string;
  depth?: number;
  meta?: string | null;
  tagName?: string;
  name?: string;
  properties?: Record<string, unknown>;
  data?: { hProperties?: Record<string, unknown>; [key: string]: unknown };
  children?: Node[];
}

function walk(node: Node, fn: (n: Node) => void) {
  fn(node);
  for (const child of node.children ?? []) walk(child, fn);
}

const HEADING_ID = /\s*\{#([a-z0-9][a-z0-9-]*)\}\s*$/;

export function remarkDocs() {
  return (tree: Node) => {
    walk(tree, (node) => {
      if (node.type === "code" && node.meta) {
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, "data-meta": node.meta } };
      }
      if (node.type === "heading") {
        const last = node.children?.[node.children.length - 1];
        const m = last?.type === "text" && last.value ? HEADING_ID.exec(last.value) : null;
        if (last && m) {
          last.value = last.value!.slice(0, m.index);
          node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id: m[1] } };
        }
      }
    });
  };
}

/** Text of a hast node, leaving out MDX components (a status label beside a heading). */
function textOf(node: Node): string {
  if (node.type === "text") return node.value ?? "";
  if (node.type === "mdxJsxTextElement" || node.type === "mdxJsxFlowElement") return "";
  return (node.children ?? []).map(textOf).join("");
}

/** The same slug for the same text everywhere: lower case, letters, digits and dashes. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export interface TocEntry {
  depth: 2 | 3;
  id: string;
  title: string;
}

export function rehypeToc(options: { toc: TocEntry[] }) {
  return (tree: Node) => {
    const seen = new Map<string, number>();
    walk(tree, (node) => {
      if (node.type !== "element" || (node.tagName !== "h2" && node.tagName !== "h3")) return;
      const title = textOf(node).trim();
      const explicit = typeof node.properties?.id === "string" ? (node.properties.id as string) : "";
      let id = explicit || slugifyHeading(title) || "section";
      const count = seen.get(id) ?? 0;
      seen.set(id, count + 1);
      if (count > 0 && !explicit) id = `${id}-${count}`;
      node.properties = { ...node.properties, id };
      options.toc.push({ depth: node.tagName === "h2" ? 2 : 3, id, title });
    });
  };
}
