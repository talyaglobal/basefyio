// Redaction for recorded evidence. Nothing here logs or returns a secret value:
// counters hold kinds and numbers only.

const MIN_SECRET_LENGTH = 8;
const WINDOW = 12; // a leaked run of this many characters of a secret refuses the write

export const PATTERNS = {
  postgresUri: /\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi,
  platformKey: /\bbf_[a-z]+_[A-Za-z0-9_-]{8,}/g,
  jwt: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g,
  email: /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g,
  ipv4: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g,
  // Full 8-group form, or any form with "::". A bare "12:30:45" is a time, not an address.
  ipv6: /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?|::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}))(?![\w:])/gi,
  internalHost:
    /\b(?:[a-z0-9-]+\.)*[a-z0-9-]+\.(?:svc|internal|local|lan|corp|cluster\.local)(?::\d+)?\b|\blocalhost(?::\d+)?\b|\b(?:kolaybase|nfyio)[\w.-]*/gi,
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Base64 substrings of `value` that stay stable whatever precedes it (offsets 0, 1, 2 mod 3). */
function alignedBase64(value) {
  const out = [];
  for (let k = 0; k < 3; k++) {
    const b = Buffer.concat([Buffer.alloc(k, 0x78), Buffer.from(value)]).toString('base64').replace(/=+$/, '');
    const rem = (k + Buffer.byteLength(value)) % 3;
    const end = rem === 1 ? b.length - 2 : rem === 2 ? b.length - 1 : b.length;
    out.push(b.slice([0, 2, 3][k], end));
  }
  return out;
}

function leafStrings(serialized) {
  try {
    const parts = [];
    const walk = (v) => {
      if (typeof v === 'string') parts.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(serialized));
    return parts.join('');
  } catch {
    return '';
  }
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Decoded views of every base64/base64url/hex-looking token (all alignments) in a document. */
function decodedViews(doc) {
  const views = [];
  try { views.push(decodeURIComponent(doc)); } catch { /* not valid percent-encoding */ }
  for (const tok of doc.match(/[A-Za-z0-9+/_-]{12,}/g) ?? []) {
    const b = tok.replace(/-/g, '+').replace(/_/g, '/');
    for (let i = 0; i < 4; i++) {
      const piece = b.slice(i);
      if (piece.length < 8) break;
      views.push(Buffer.from(piece, 'base64').toString('latin1'));
    }
    if (/^[0-9a-fA-F]+$/.test(tok)) {
      for (let i = 0; i < 2; i++) views.push(Buffer.from(tok.slice(i, tok.length - ((tok.length - i) % 2)), 'hex').toString('latin1'));
    }
  }
  return views;
}

/** The forms in which a secret can appear in a body or a header. */
function variants(value) {
  const out = new Set([value]);
  out.add(encodeURIComponent(value));
  out.add(JSON.stringify(value).slice(1, -1));
  out.add(Buffer.from(value).toString('base64'));
  out.add(Buffer.from(value).toString('base64url'));
  out.add(Buffer.from(value).toString('base64').replace(/=+$/, ''));
  // Base64 at the three byte alignments (a value after "user:" or any other prefix), both alphabets.
  for (const a of alignedBase64(value)) { out.add(a); out.add(a.replace(/\+/g, '-').replace(/\//g, '_')); }
  out.add(Buffer.from(value).toString('hex'));
  out.add(Buffer.from(value).toString('hex').toUpperCase());
  return [...out].filter((v) => v.length >= MIN_SECRET_LENGTH);
}

/**
 * @param {{secrets?: Array<{value: string, label: string}>, urls?: string[], hosts?: string[], ids?: string[]}} cfg
 *   secrets: values that must never appear, with the placeholder label to print instead.
 *   urls: project URLs, replaced by <project-url>. hosts: replaced by <project-host>.
 *   ids: project ids / refs, replaced by <project-id>.
 */
export function createRedactor(cfg = {}) {
  const secrets = (cfg.secrets ?? []).filter((s) => s && typeof s.value === 'string' && s.value.length > 0);
  for (const s of secrets) {
    if (s.value.length < MIN_SECRET_LENGTH) {
      throw Object.assign(new Error(`a supplied secret (${s.label}) is shorter than ${MIN_SECRET_LENGTH} characters; it cannot be redacted safely`), { safe: true });
    }
  }
  const counts = {};
  const bump = (kind) => (counts[kind] = (counts[kind] ?? 0) + 1);

  // Longest first, so a key is never half-replaced by a shorter one that is a prefix of it.
  const known = [];
  for (const s of secrets) for (const v of variants(s.value)) known.push({ v, label: `<${s.label}>`, kind: `secret:${s.label}` });
  for (const u of cfg.urls ?? []) if (u) for (const v of variants(u)) known.push({ v, label: '<project-url>', kind: 'project-url' });
  for (const h of cfg.hosts ?? []) if (h) known.push({ v: h, label: '<project-host>', kind: 'project-host' });
  for (const i of cfg.ids ?? []) if (i && i.length >= 6) for (const v of variants(i)) known.push({ v, label: '<project-id>', kind: 'project-id' });
  known.sort((a, b) => b.v.length - a.v.length);
  const knownRes = known.map((k) => ({ ...k, re: new RegExp(escapeRe(k.v), 'g') }));

  function text(input) {
    let s = String(input);
    for (const k of knownRes) {
      s = s.replace(k.re, () => (bump(k.kind), k.label));
    }
    s = s.replace(PATTERNS.postgresUri, () => (bump('connection-string'), '<connection-string>'));
    s = s.replace(PATTERNS.platformKey, () => (bump('platform-key'), '<api-key>'));
    s = s.replace(PATTERNS.jwt, () => (bump('jwt'), '<jwt>'));
    s = s.replace(PATTERNS.email, (m) => {
      if (/@example\.com$/i.test(m)) return m;
      bump('email');
      return 'redacted@example.com';
    });
    s = s.replace(PATTERNS.ipv4, () => (bump('ip'), '<ip-address>'));
    s = s.replace(PATTERNS.ipv6, () => (bump('ip'), '<ip-address>'));
    s = s.replace(PATTERNS.internalHost, () => (bump('internal-host'), '<internal-host>'));
    return s;
  }

  // A value under a key that names a credential is replaced whatever its shape (placeholders stay).
  const SECRET_KEY = /^(?:.*[_-])?(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|cookie|set-cookie)$/i;
  const PLACEHOLDER = /^<[\w-]+>$/;

  function deep(value) {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[text(k)] = typeof v === 'string' && v !== '' && SECRET_KEY.test(k) && !PLACEHOLDER.test(v) && !/^Bearer <[\w-]+>$/.test(v)
          ? (bump('credential-key'), '<redacted>')
          : deep(v);
      }
      return out;
    }
    return value;
  }

  /**
   * The last gate before a file is written. Returns the list of problems (kinds
   * only, never values); an empty list means the document may be written.
   */
  function findLeaks(serialized) {
    const problems = [];
    const lower = serialized.toLowerCase();
    // Letters and digits only. Also the string values on their own, joined in order, so field
    // names between the pieces of a split value do not break the match.
    const normDoc = norm(serialized) + '|' + norm(leafStrings(serialized));
    const views = decodedViews(serialized);
    for (const s of secrets) {
      for (const v of variants(s.value)) {
        if (serialized.includes(v)) problems.push(`${s.label}: full value (or an encoding of it) survived`);
      }
      const val = s.value;
      const reversed = [...val].reverse().join('');
      const windows = (text, hay) => {
        for (let i = 0; i + WINDOW <= text.length; i++) if (hay.includes(text.slice(i, i + WINDOW))) return true;
        return false;
      };
      if (windows(val.toLowerCase(), lower)) problems.push(`${s.label}: a run of ${WINDOW}+ characters of the value survived`);
      // Split, separated or reversed: compare only letters and digits, in document order.
      if (windows(norm(val), normDoc) || windows(norm(reversed), normDoc)) problems.push(`${s.label}: the value survived split, separated or reversed`);
      for (const view of views) {
        const vl = view.toLowerCase();
        if (windows(val.toLowerCase(), vl) || windows(norm(val), norm(view))) {
          problems.push(`${s.label}: the value survived inside a base64 or hex token`);
          break;
        }
      }
    }
    for (const u of cfg.urls ?? []) if (u && serialized.includes(u)) problems.push('project-url survived');
    for (const h of cfg.hosts ?? []) if (h && serialized.includes(h)) problems.push('project-host survived');
    for (const i of cfg.ids ?? []) if (i && i.length >= 6 && serialized.includes(i)) problems.push('project-id survived');
    const fresh = (re) => new RegExp(re.source, re.flags);
    if (fresh(PATTERNS.jwt).test(serialized)) problems.push('a JWT-shaped string survived');
    if (fresh(PATTERNS.platformKey).test(serialized)) problems.push('a platform key shape survived');
    if (fresh(PATTERNS.postgresUri).test(serialized)) problems.push('a connection string survived');
    if (fresh(PATTERNS.ipv4).test(serialized) || fresh(PATTERNS.ipv6).test(serialized)) problems.push('an IP address survived');
    if (fresh(PATTERNS.internalHost).test(serialized)) problems.push('an internal host name survived');
    for (const m of serialized.match(PATTERNS.email) ?? []) {
      if (!/@example\.com$/i.test(m)) {
        problems.push('an e-mail address outside example.com survived');
        break;
      }
    }
    return [...new Set(problems)];
  }

  return { text, deep, findLeaks, counts };
}
