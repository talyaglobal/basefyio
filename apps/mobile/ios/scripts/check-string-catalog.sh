#!/usr/bin/env bash
# Proves that the catalogs build-strings.mjs writes mean what the messages say: compiles one with Xcode's own tool and
# prints plurals, reordered arguments and percent signs through Foundation. No real message has a plural yet, so
# nothing else would notice. Needs Xcode; run from any directory.
set -euo pipefail

scripts=$(cd "$(dirname "$0")/../../scripts" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

node --input-type=module - "$scripts/build-strings.mjs" "$work" <<'JS'
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [script, work] = process.argv.slice(2);
const { compile, stringCatalog, swiftStrings } = await import(pathToFileURL(script));
const entries = compile({
  en: {
    't.projects': 'In {team}: {count, plural, one {# project} other {# projects}}',
    't.order': '{first} of {second}, 5%',
    't.percent': '100% done',
  },
  ru: {
    't.projects': '{count, plural, one {# проект} few {# проекта} many {# проектов} other {# проекта}} в {team}',
    't.order': '{second}: {first}, 5%',
  },
});
writeFileSync(`${work}/Localizable.xcstrings`, stringCatalog(entries));
writeFileSync(`${work}/main.swift`, `${swiftStrings(entries)}
let language = Bundle.main.preferredLocalizations[0]
func check(_ expected: [String: String], _ resource: LocalizedStringResource) {
    let text = String(localized: resource)
    print(text == expected[language] ? "ok  " : "FAIL", language, text)
    if text != expected[language] { exit(1) }
}
check(["en": "In Acme: 1 project", "ru": "1 проект в Acme"], Strings.tProjects(count: 1, team: "Acme"))
check(["en": "In Acme: 3 projects", "ru": "3 проекта в Acme"], Strings.tProjects(count: 3, team: "Acme"))
check(["en": "In Acme: 5 projects", "ru": "5 проектов в Acme"], Strings.tProjects(count: 5, team: "Acme"))
check(["en": "1 of 2, 5%", "ru": "2: 1, 5%"], Strings.tOrder(first: "1", second: "2"))
check(["en": "100% done", "ru": "100% done"], Strings.tPercent)
`);
JS

# The folder of a command line tool is its main bundle, which is where the app looks too.
xcrun xcstringstool compile "$work/Localizable.xcstrings" --output-directory "$work"
xcrun --sdk macosx swiftc "$work/main.swift" -o "$work/check"
for language in en ru; do
  "$work/check" -AppleLanguages "($language)" -AppleLocale "$language"
done
