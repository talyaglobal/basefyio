/* eslint-disable no-console */
/**
 * Static guard for accessible names (#152). Finds, without running the app:
 *
 *  - buttons (`<button>`, `<Button>`) whose only content is an icon and that carry no
 *    aria-label, aria-labelledby or title: a screen reader announces them as "button";
 *  - switches, checkboxes and select triggers (`<Switch>`, `<Checkbox>`, `<SelectTrigger>`)
 *    with neither aria-label, aria-labelledby nor an id a <Label htmlFor> can point at.
 *
 * Files under ENFORCED fail the check; everything else is reported as a warning, so the
 * enforced set can grow one area at a time. `--all` lists the warnings too.
 *
 * It reads the source with the project's `typescript` parser; it is a heuristic, not axe:
 * a name built at runtime (a spread of props, a component that adds its own label) is
 * trusted as long as the element has attributes or content that could carry one.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'components'];
const SOURCE_EXT = new Set(['.tsx', '.jsx']);

/** Areas the QA sweep checks; a nameless control here fails the build. */
const ENFORCED = [
  'app/dashboard/projects/page.tsx',
  'app/dashboard/projects/[id]/settings',
  'app/dashboard/projects/[id]/auth',
  'app/dashboard/projects/[id]/embeddings',
  'app/dashboard/team',
  'components/project-auth.tsx',
  'components/project-settings-view.tsx',
  'components/ai-assistant.tsx',
  'components/ai-assistant-v2.tsx',
];

const BUTTONS = new Set(['button', 'Button']);
const LABELLED_CONTROLS = new Set(['Switch', 'Checkbox', 'SelectTrigger']);
const NAME_ATTRS = new Set(['aria-label', 'aria-labelledby', 'title']);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      walk(full, out);
    } else if (SOURCE_EXT.has(path.extname(entry.name)) && !/\.(test|spec)\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function tagName(node) {
  return node.tagName.getText();
}

function attributes(opening) {
  const names = new Set();
  let spread = false;
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(prop)) spread = true;
    else names.add(prop.name.getText());
  }
  return { names, spread };
}

/** Whether an expression inside `{…}` could render text (anything that is not only JSX). */
function expressionHasText(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return expressionHasText(expr.expression);
  if (ts.isJsxElement(expr) || ts.isJsxSelfClosingElement(expr) || ts.isJsxFragment(expr)) return nodeHasText(expr);
  if (ts.isConditionalExpression(expr)) return expressionHasText(expr.whenTrue) || expressionHasText(expr.whenFalse);
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return expressionHasText(expr.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return expressionHasText(expr.left) || expressionHasText(expr.right);
    }
  }
  // Identifiers, calls, template strings, literals: may well be text.
  return true;
}

/** Whether a JSX node renders any text a screen reader would read. */
function nodeHasText(node) {
  if (ts.isJsxText(node)) return node.getText().trim().length > 0;
  if (ts.isJsxExpression(node)) return expressionHasText(node.expression);
  if (ts.isJsxSelfClosingElement(node)) {
    const { names, spread } = attributes(node);
    // An icon (<Trash2 />) has no text; a component given a label or children prop may.
    if ([...names].some((n) => NAME_ATTRS.has(n) || n === 'children' || n === 'label')) return true;
    return spread && !/^[A-Z]/.test(tagName(node));
  }
  if (ts.isJsxElement(node)) {
    const { names } = attributes(node.openingElement);
    if ([...names].some((n) => n === 'aria-label' || n === 'aria-labelledby')) return true;
    return node.children.some(nodeHasText);
  }
  if (ts.isJsxFragment(node)) return node.children.some(nodeHasText);
  return false;
}

function check(file) {
  const src = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const report = (node, message) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
    found.push(`${rel(file)}:${line + 1}: ${message}`);
  };
  const visit = (node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagName(opening);
      const { names, spread } = attributes(opening);
      const named = [...names].some((n) => NAME_ATTRS.has(n));
      if (BUTTONS.has(tag) && !named && !spread && !names.has('asChild')) {
        const hasText = ts.isJsxElement(node) ? node.children.some(nodeHasText) : names.has('children');
        if (!hasText) report(node, `<${tag}> has no text and no aria-label, aria-labelledby or title`);
      }
      if (LABELLED_CONTROLS.has(tag) && !spread && !names.has('aria-label') && !names.has('aria-labelledby') && !names.has('id')) {
        report(node, `<${tag}> has no aria-label, aria-labelledby or id for a <Label htmlFor>`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function main() {
  const showAll = process.argv.includes('--all');
  const files = SOURCE_DIRS.flatMap((d) => walk(path.join(ROOT, d), []));
  const errors = [];
  const warnings = [];
  for (const file of files) {
    const r = rel(file);
    const enforced = ENFORCED.some((p) => r === p || r.startsWith(`${p}/`) || r.startsWith(`${p}.`));
    for (const issue of check(file)) (enforced ? errors : warnings).push(issue);
  }
  if (showAll) for (const w of warnings) console.warn(`warning ${w}`);
  for (const e of errors) console.error(`error   ${e}`);
  console.log(
    `check-a11y-names: ${files.length} files, ${errors.length} error(s) in enforced areas, ${warnings.length} warning(s) elsewhere${showAll ? '' : ' (--all lists them)'}`,
  );
  if (errors.length) process.exit(1);
}

if (require.main === module) main();

module.exports = { check, nodeHasText };
