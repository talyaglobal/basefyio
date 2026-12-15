/* eslint-disable no-console */
/**
 * Static guard for unreadable controls. Fails the build when a button, badge, link or action carries a
 * dark or saturated background class (`bg-primary`, `bg-destructive`, `bg-red-600`, `bg-emerald-600`, ...) and
 * NO text colour class: the text then inherits the page's dark foreground and shows black on a dark fill
 * (the Accept / Delete / Connected cases of 2026-12-07).
 *
 * It looks at the className of <Button>, <button>, <Badge>, <a>, <Link>, <AlertDialogAction>, <DialogClose>
 * and chips (`<span>` with padding). Dots, bars and icon tiles (rounded-full without padding, no text) are
 * ignored. The Button and Badge components bring their own foreground for their variants; this only
 * catches a hand-written dark background on top of them.
 *
 * Run: node scripts/check-contrast-classes.js   (runs before every build)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['app', 'components'];
// Solid fills whose own text colour is light (or flips with the theme): the semantic tones of
// @basefyio/ui (solid `bg-warning` and `bg-neutral` included), the ink fills (`bg-foreground`,
// `bg-neutral`, `bg-faint`, `bg-link`, `bg-chart-N`), the brand fills (`bg-brand`, `bg-gold`,
// `bg-surface-navy`; their tints such as `bg-brand-subtle` are light), and the raw palette that older
// screens still use.
const DARK =
  /(?<![\w:-])bg-(?:primary|brand|brand-hover|brand-active|gold|gold-hover|surface-navy|surface-navy-hover|destructive|danger|success|warning|info|neutral|foreground|faint|link|input|chart-\d|syntax-\w+|(?:red|rose|pink|purple|violet|indigo|blue|sky|cyan|teal|emerald|green|lime|orange|amber|yellow)-[5-9]00|(?:slate|gray|zinc|stone)-[6-9]00|black)(?![\w/-])/;
// Text utilities that are not colours: Tailwind sizes and alignment, plus the named type scale of
// the dashboard and of the @basefyio/ui preset.
const NOT_A_COLOR =
  /^text-(?:sm|xs|base|lg|xl|\dxl|left|right|center|start|end|justify|ellipsis|clip|nowrap|wrap|balance|pretty|\[\d+px\]|body|body-sm|caption|title|title-sm|title-lg|display|mono|mono-sm|mono-xs|code|prose|prose-lg|lead|doc-h[123]|site-h[12])$/;

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** The offending class strings of one source text: [{ line, tag, classes }]. */
function scan(source) {
  const found = [];
  const re =
    /<(Button|button|Badge|a|Link|span|AlertDialogAction|DialogClose)\b[^>]*?className=(?:"([^"]*)"|\{`([^`]*)`\}|\{cn\(([^)]*)\)\})/gs;
  let m;
  while ((m = re.exec(source))) {
    const classes = (m[2] || m[3] || m[4] || '').replace(/\s+/g, ' ');
    if (!DARK.test(classes)) continue;
    if (/rounded-full/.test(classes) && !/(?:^| )(?:px|py|p)-/.test(classes)) continue; // dot or bar
    if (m[1] === 'span' && !/(?:^| )(?:px|py)-/.test(classes)) continue; // icon tile or bar, no padding
    const hasColour = (classes.match(/(?<![\w:-])text-[\w/\[\]#.-]+/g) || []).some((t) => !NOT_A_COLOR.test(t));
    if (hasColour) continue;
    found.push({ line: source.slice(0, m.index).split('\n').length, tag: m[1], classes: classes.slice(0, 110) });
  }
  return found;
}

module.exports = { scan };

if (require.main === module) {
  let failures = 0;
  for (const d of DIRS) {
    for (const file of walk(path.join(ROOT, d), [])) {
      for (const f of scan(fs.readFileSync(file, 'utf8'))) {
        failures++;
        console.error(`${path.relative(ROOT, file)}:${f.line} <${f.tag}> dark background without a text colour: ${f.classes}`);
      }
    }
  }
  if (failures) {
    console.error(`\n[check-contrast-classes] ${failures} control(s) would show dark text on a dark background. Add a text colour (e.g. text-white or text-primary-foreground) or use a Button/Badge variant.`);
    process.exit(1);
  }
  console.log('[check-contrast-classes] Passed.');
}
