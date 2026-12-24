#!/usr/bin/env node
/**
 * Writes the text of the SEO records (src/lib/content/*.ts) to content/records/<kind>/<slug>.json, one flat file per
 * page: the English side of their translations (docs/ops/i18n-guards.md, "Long content"). Node 22.15 or newer.
 *
 *   npm run records:export             write the files (after changing a record or a plan number it names)
 *   npm run records:export -- --check  exit 1 when a file differs; the unit tests do the same
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./ts-hooks.mjs";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../content/records");

/** Every file as it should be: { "compare/supabase.json": "{…}\n" }. */
export async function recordFiles() {
  const [{ recordTexts }, { COMPARISONS }, { GUIDES }, { GLOSSARY }, { INTEGRATIONS }, { USE_CASES }, { GENERATED_FUNCTION_TEMPLATES }] = await Promise.all([
    import("../src/lib/content/record-text.ts"),
    import("../src/lib/content/comparisons.ts"),
    import("../src/lib/content/guides.ts"),
    import("../src/lib/content/glossary.ts"),
    import("../src/lib/content/integrations.ts"),
    import("../src/lib/content/use-cases.ts"),
    import("../src/lib/function-templates.generated.ts"),
  ]);
  const files = {};
  const put = (kind, slug, record) => { files[`${kind}/${slug}.json`] = `${JSON.stringify(recordTexts(record), null, 2)}\n`; };
  for (const [kind, records] of Object.entries({ compare: COMPARISONS, guides: GUIDES, learn: GLOSSARY, integrations: INTEGRATIONS, "use-cases": USE_CASES })) {
    for (const r of records) put(kind, r.slug, r);
  }
  // Of a function template the docs show only what each secret is for; its code is the same in every language.
  for (const t of GENERATED_FUNCTION_TEMPLATES) if (t.secrets.length) put("function-templates", t.id, Object.fromEntries(t.secrets.map((s) => [s.name, s.help])));
  return files;
}

/** The files that are missing, different or left over. */
export function staleRecords(files) {
  const have = fs.existsSync(OUT) ? fs.readdirSync(OUT, { recursive: true }).map((f) => String(f).split(path.sep).join("/")).filter((f) => f.endsWith(".json")) : [];
  const wrong = Object.entries(files).filter(([f, text]) => !have.includes(f) || fs.readFileSync(path.join(OUT, f), "utf8") !== text);
  return [...wrong.map(([f]) => f), ...have.filter((f) => !Object.hasOwn(files, f))];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await recordFiles();
  const stale = staleRecords(files);
  if (process.argv.includes("--check")) {
    for (const f of stale) console.error(`content/records/${f} is out of date: run npm run records:export`);
    if (stale.length) process.exitCode = 1;
    else console.log(`records: ${Object.keys(files).length} files up to date`);
  } else {
    for (const f of stale) {
      if (!Object.hasOwn(files, f)) fs.rmSync(path.join(OUT, f));
      else {
        fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
        fs.writeFileSync(path.join(OUT, f), files[f]);
      }
    }
    console.log(`records: ${Object.keys(files).length} files, ${stale.length} written`);
  }
}
