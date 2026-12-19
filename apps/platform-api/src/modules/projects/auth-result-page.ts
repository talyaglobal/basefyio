/** Escapes text for an HTML page. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The minimal, self-contained page (no assets to fetch) a person sees after opening a link from
 * an auth mail in a browser: verify-email and magic-link.
 */
export function authResultPage(title: string, detail: string, ok: boolean): string {
  const accent = ok ? '#0d9488' : '#dc2626';
  const mark = ok ? '&#10003;' : '&#33;';
  const t = esc(title);
  const d = esc(detail);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${t}</title></head>
<body style="margin:0;background:#f8fafc;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
  <div style="max-width:420px;margin:12vh auto;padding:32px;background:#fff;border-radius:16px;
              box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center;">
    <div style="width:56px;height:56px;margin:0 auto 20px;border-radius:50%;
                background:${accent}1a;color:${accent};font-size:28px;line-height:56px;">${mark}</div>
    <h1 style="margin:0 0 10px;font-size:20px;color:#0f172a;">${t}</h1>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#475569;">${d}</p>
  </div>
</body></html>`;
}
