/**
 * Just enough of a DOM for react-dom to mount a component under vitest's node environment, so effects
 * run and buttons can be pressed: elements, text and attributes. There is no layout, no parsing and no
 * event system: press() and submit() call the handler React keeps on the element.
 */
import { act, type ReactElement } from 'react';

class TinyNode {
  childNodes: TinyNode[] = [];
  parentNode: TinyNode | null = null;
  /** Set by the document, which makes every node. */
  ownerDocument: unknown = null;
  nodeValue: string | null = null;
  constructor(public nodeType: number, public nodeName: string) {}
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling(): TinyNode | null {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  appendChild(node: TinyNode) { return this.insertBefore(node, null); }
  insertBefore(node: TinyNode, before: TinyNode | null) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: TinyNode) {
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node: TinyNode | null): boolean { return !!node && (node === this || this.contains(node.parentNode)); }
  addEventListener() {}
  removeEventListener() {}
  get textContent(): string { return this.nodeType === 3 ? (this.nodeValue ?? '') : this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(text: string) {
    this.childNodes.forEach((n) => (n.parentNode = null));
    this.childNodes = [];
    if (text) this.appendChild(tinyDocument.createTextNode(text));
  }
}

export class TinyElement extends TinyNode {
  attributes: Record<string, string> = {};
  style: Record<string, unknown> = { setProperty: () => {} };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  options: unknown[] = [];
  constructor(tag: string) { super(1, tag.toUpperCase()); }
  get tagName() { return this.nodeName; }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  hasAttribute(name: string) { return name in this.attributes; }
  /** Every element below, in document order. */
  all(tag?: string): TinyElement[] {
    return this.childNodes.flatMap((n) => (n instanceof TinyElement ? [...(!tag || n.tagName === tag.toUpperCase() ? [n] : []), ...n.all(tag)] : []));
  }
}

class TinyDocument extends TinyNode {
  documentElement: TinyElement;
  body: TinyElement;
  activeElement = null;
  defaultView: unknown = null;
  constructor() {
    super(9, '#document');
    this.documentElement = Object.assign(this.createElement('html'), { lang: 'en' });
    this.body = this.createElement('body');
  }
  createElement(tag: string) { return Object.assign(new TinyElement(tag), { ownerDocument: this }); }
  createElementNS(_ns: string, tag: string) { return this.createElement(tag); }
  createTextNode(text: string) { return Object.assign(new TinyNode(3, '#text'), { nodeValue: text, ownerDocument: this }); }
  createComment(text: string) { return Object.assign(new TinyNode(8, '#comment'), { nodeValue: text, ownerDocument: this }); }
}

const tinyDocument: TinyDocument = new TinyDocument();

/** Puts the document in place of the browser's. Call it before react-dom is imported. */
export function installTinyDom() {
  const win = Object.assign(globalThis as Record<string, unknown>, {
    document: tinyDocument,
    location: { search: '', href: 'http://localhost/dashboard/billing', hostname: 'localhost' },
    getComputedStyle: () => ({ color: 'rgb(1, 2, 3)' }),
    HTMLIFrameElement: class {},
    IS_REACT_ACT_ENVIRONMENT: true,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  });
  win.window = win;
  // react-dom reads it; Node has it from version 21 on (read-only there), CI runs the dashboard tests on 20.
  if (!('navigator' in globalThis)) win.navigator = { userAgent: 'node' };
  tinyDocument.defaultView = win;
}

/** Mounts a component and waits for its effects and the answers they ask for. */
export async function mount(element: ReactElement) {
  const { createRoot } = await import('react-dom/client');
  const container = tinyDocument.createElement('div');
  const root = createRoot(container as never);
  await act(async () => root.render(element));
  return { container, unmount: () => act(async () => root.unmount()) };
}

const propsOf = (el: TinyElement) => {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  return (el as unknown as Record<string, Record<string, (e: unknown) => unknown>>)[key!];
};
const event = { preventDefault: () => {}, stopPropagation: () => {} };

/** Presses the first enabled button (or link) with exactly this text. */
export async function press(within: TinyElement, text: string) {
  const button = within.all().find((e) => ['BUTTON', 'A'].includes(e.tagName) && e.textContent === text && !e.hasAttribute('disabled'));
  if (!button) throw new Error(`no enabled button "${text}" in: ${within.textContent}`);
  await act(async () => void propsOf(button).onClick(event));
}

export async function submit(form: TinyElement) {
  await act(async () => void (await propsOf(form).onSubmit(event)));
}

/** The text of the page, one line per text node, for comparing whole sections. */
export const textOf = (el: TinyElement) => el.textContent.replace(/\s+/g, ' ').trim();
