// A small ICU MessageFormat parser for the catalogs: arguments, plural, selectordinal, select, '#',
// rich-text tags and apostrophe quoting, as next-intl reads them. No dependencies.
// It checks structure only: number and date skeletons are kept as opaque text.

/**
 * Nodes: { type: 'text', value, start, end } (value unquoted; start/end are raw offsets),
 * { type: 'pound' }, { type: 'arg', name, format, style }, { type: 'plural' | 'selectordinal' | 'select',
 * name, offset, options: { key: nodes } }, { type: 'tag', name, children }.
 * Throws an Error with a position on malformed input.
 */
export function parseIcu(src) {
  let i = 0;
  const fail = (msg) => {
    throw new Error(`${msg} at position ${i}`);
  };
  const space = () => {
    while (/\s/.test(src[i] ?? '')) i++;
  };
  const word = (re, what) => {
    space();
    const m = re.exec(src.slice(i));
    if (!m) fail(`expected ${what}`);
    i += m[0].length;
    space();
    return m[0];
  };
  const expect = (c) => {
    if (src[i] !== c) fail(`expected "${c}"`);
    i++;
  };

  function nodes(inPlural, tag, nested) {
    const out = [];
    let value = '';
    let start = i;
    const flush = () => {
      if (i > start) out.push({ type: 'text', value, start, end: i });
      value = '';
    };
    while (i < src.length) {
      const c = src[i];
      if (c === "'") {
        if (src[i + 1] === "'") {
          value += "'";
          i += 2;
        } else if (/[{}<>]/.test(src[i + 1] ?? '') || (inPlural && src[i + 1] === '#')) {
          // Quoted text runs to the next single apostrophe, or to the end of the message.
          i++;
          while (i < src.length) {
            if (src[i] === "'") {
              if (src[i + 1] !== "'") break;
              i++;
            }
            value += src[i++];
          }
          i = Math.min(i + 1, src.length);
        } else {
          value += c;
          i++;
        }
      } else if (c === '{') {
        flush();
        out.push(argument());
        start = i;
      } else if (c === '}') {
        if (!nested) fail('unexpected "}"');
        if (tag) fail(`<${tag}> is not closed`);
        break;
      } else if (c === '#' && inPlural) {
        flush();
        i++;
        out.push({ type: 'pound' });
        start = i;
      } else if (c === '<' && /[A-Za-z/]/.test(src[i + 1] ?? '')) {
        const close = /^<\/([\w.-]+)\s*>/.exec(src.slice(i));
        if (close) {
          if (close[1] !== tag) fail(`unexpected </${close[1]}>`);
          flush();
          i += close[0].length;
          return out;
        }
        const open = /^<([A-Za-z][\w.-]*)\s*(\/?)>/.exec(src.slice(i));
        if (!open) fail('malformed tag (attributes are not allowed)');
        flush();
        i += open[0].length;
        out.push({ type: 'tag', name: open[1], children: open[2] ? [] : nodes(inPlural, open[1], nested) });
        start = i;
      } else {
        value += c;
        i++;
      }
    }
    if (tag) fail(`<${tag}> is not closed`);
    flush();
    return out;
  }

  function argument() {
    expect('{');
    const name = word(/^[\p{L}\p{N}_]+/u, 'an argument name');
    if (src[i] === '}') {
      i++;
      return { type: 'arg', name, format: null, style: null };
    }
    expect(',');
    const format = word(/^[a-z]+/i, 'an argument type');
    if (['plural', 'selectordinal', 'select'].includes(format)) {
      expect(',');
      space();
      let offset = 0;
      const off = format === 'select' ? null : /^offset:\s*(\d+)\s*/.exec(src.slice(i));
      if (off) {
        offset = Number(off[1]);
        i += off[0].length;
      }
      const options = {};
      while (src[i] !== '}') {
        if (i >= src.length) fail(`{${name}} is not closed`);
        const key = word(format === 'select' ? /^[^\s{},]+/ : /^(?:=\d+|zero|one|two|few|many|other)(?=\s*\{)/, `a ${format} branch`);
        if (Object.hasOwn(options, key)) fail(`duplicate branch "${key}"`);
        expect('{');
        options[key] = nodes(format !== 'select', null, true);
        expect('}');
        space();
      }
      i++;
      if (!Object.hasOwn(options, 'other')) fail(`{${name}, ${format}} has no "other" branch`);
      return { type: format, name, offset, options };
    }
    if (!['number', 'date', 'time'].includes(format)) fail(`unknown argument type "${format}"`);
    let style = null;
    if (src[i] === ',') {
      const end = src.indexOf('}', ++i);
      if (end === -1) fail(`{${name}} is not closed`);
      style = src.slice(i, end).trim();
      i = end;
    }
    expect('}');
    return { type: 'arg', name, format, style };
  }

  const ast = nodes(false, null, false);
  if (i < src.length) fail('unexpected text');
  return ast;
}

/** Every text node, depth first. */
export function textNodes(ast) {
  return ast.flatMap((n) => {
    if (n.type === 'text') return [n];
    if (n.type === 'tag') return textNodes(n.children);
    return n.options ? Object.values(n.options).flatMap(textNodes) : [];
  });
}

/** The visible text without arguments and tags, all branches joined. */
export function visibleText(ast) {
  return textNodes(ast).map((n) => n.value).join(' ').replace(/\s+/g, ' ').trim();
}

/** Length of the longest reading of the message; an argument counts as `argLength` characters. */
export function longestReading(ast, argLength = 4) {
  return ast.reduce((sum, n) => {
    if (n.type === 'text') return sum + [...n.value].length;
    if (n.type === 'pound') return sum + 1;
    if (n.type === 'tag') return sum + longestReading(n.children, argLength);
    if (n.options) return sum + Math.max(...Object.values(n.options).map((o) => longestReading(o, argLength)));
    return sum + argLength;
  }, 0);
}
