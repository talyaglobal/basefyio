/**
 * The plain-text part of a platform mail, made from its HTML (#302).
 *
 * An HTML-only message is a classic spam signal, and a text part is what a
 * text-only client or a screen reader shows. Links keep their address next to
 * their label ("Accept Invitation (https://app.basefyio.com/...)"), so the
 * text part works on its own. Style, head and conditional Outlook blocks are
 * dropped; entities are decoded; blank runs collapse.
 */
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rarr: '->',
  larr: '<-',
  mdash: '-',
  ndash: '-',
  hellip: '...',
  copy: '(c)',
  middot: '·',
  bull: '*',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      // Pictographs (the template icons) say nothing in plain text.
      if (!Number.isFinite(n) || n > 0xffff) return '';
      return String.fromCharCode(n);
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html;
  // Outlook-only blocks (`<!--[if mso]>…<![endif]-->`) repeat the content for Outlook; the
  // `<!--[if !mso]><!-->` wrapper around the real content is an ordinary comment pair.
  s = s.replace(/<!--\[if [^\]]*\]>(?!<!-->)[\s\S]*?<!\[endif\]-->/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, '');
  // Line breaks in the source are spaces in HTML; only tags break lines.
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/<\/(span|td|th)>/gi, (m) => `${m} `);
  s = s.replace(/<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
    const text = decodeEntities(label.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const url = decodeEntities(href).trim();
    if (!url || /^mailto:/i.test(url) && text.includes(url.slice(7))) return text;
    if (!text || text === url) return url;
    return `${text} (${url})`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|h[1-6]|tr|table|li|ul|ol|section)>/gi, '\n\n');
  s = s.replace(/<li\b[^>]*>/gi, '- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * HTML-escapes a value for text or a double-quoted attribute. The one escaping of the mails: templates get
 * plain data and call this (or `mailText`, which does) where they insert it; nothing is escaped before that.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A subject is plain text on one line: a line break in a name must not start another mail header. */
export function subjectLine(subject: string): string {
  return subject.replace(/[\r\n]+/g, ' ');
}
