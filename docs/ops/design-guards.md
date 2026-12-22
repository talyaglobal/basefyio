# Design guards

Automated checks that keep the old visual patterns out of the code. They run in `.github/workflows/ci.yml` on every push and pull request. The design lint, the token and font checks and the evidence redaction tests run in the `Design guards` job, from the repository root, with no install. The guided tours check and its tests run in the `Admin UI — typecheck` job, because the check transpiles the tour files with the dashboard's `typescript` package.

The checks for hardcoded text and translations are described in [i18n-guards.md](i18n-guards.md).

## What runs

| Command | What it checks |
| --- | --- |
| `node scripts/design-lint.mjs` | The "never" list (redesign plan, section 3.10) in `.tsx`, `.ts`, `.jsx`, `.css` and `.mdx` files under `apps/website/src`, `apps/admin-ui/{app,components,lib}` and `packages/ui`. |
| `node --test scripts/design-lint.test.mjs` | The linter's own tests (one match and one near miss per rule, plus the ratchet logic). |
| `node packages/ui/scripts/check-contrast.mjs` | Every text/ground pair of the design tokens against its WCAG minimum, in both themes. |
| `node packages/ui/scripts/build-tokens.mjs --check` | The generated token files match `packages/ui/tokens.json`. |
| `node packages/ui/scripts/check-fonts.mjs` | The shipped fonts hold every letter of the supported languages, and the extra subsets do not load on English pages. |
| `node apps/admin-ui/scripts/check-tours.js` | Every anchor a guided-tour step targets exists in `app/` or `components/` (also part of the dashboard prebuild). Anchors that survive only inside a comment do not count. Tests: `node --test apps/admin-ui/scripts/check-tours.test.mjs`. |

## Lint rules

Each violation has a stable rule id: `gradient`, `clip-text`, `blur`, `shadow`, `radius`, `rounded-full`, `transition-all`, `hover-transform`, `attention-animation`, `scroll-reveal`, `uppercase-tracking`, `arbitrary-text-size`, `small-text`, `heavy-weight`, `mono-outside-code`, `raw-palette`, `raw-hex`, `emoji`, `raw-element`, `native-select`, `banned-copy` (apps/website only) and `disable-reason` (a malformed disable comment).

Notes on how they match:

- Comments, test files (`*.test.*`, `*.spec.*`, `__tests__/`), generated token files and fenced code blocks in `.mdx` are not scanned.
- Shadows: only the named tokens pass, as classes (`shadow-none`, `shadow-float`, `shadow-raised`, `shadow-brand`, `shadow-window`, with any variant such as `hover:`) or as `box-shadow: var(--shadow-float|raised|brand|window)`. A colour or opacity suffix (`shadow-brand/40`) and any other value are reported. `animate-spin` is allowed; `font-semibold` is allowed.
- `rounded-full` and `mono-outside-code` are heuristics (avatars, switches, radios and spinners may be round; code components may be monospace). They never fail a strict path; they are only counted against the baseline. `mono-outside-code` also ignores the primitive folders and `apps/website/src/app/design/` (the type specimens; a primitive may take a `mono` prop and apply `font-bf-mono`).
- `native-select` is a literal `<select>` (it is no longer part of `raw-element`). It has zero tolerance in every file outside the primitive folders, with no baseline: use `FormSelect` (`apps/admin-ui/components/ui/form-select.tsx`) or the Radix `Select`.
- `raw-element` (`<button>`, `<table>`) ignores the primitive folders: `apps/website/src/ui`, `apps/website/src/components/ui`, `apps/admin-ui/components/ui`.
- `scroll-reveal` reports every `IntersectionObserver` for review. A legitimate one (for example lazy loading) gets a disable comment with the reason.

Useful flags: `--rule <id>`, `--path <glob>` (skips the ratchet comparison, strict paths still fail), `--list` (print every violation, not only the strict ones), `--json`.

## What the brand direction allows (owner, 2026-12-15)

The marketing site moved from a flat, text-only look to a colourful brand look, and then (marketing v3, the "project window" direction) to white pages with one cobalt stage per page and product windows on it. None of the following is on the "never" list, and the linter's tests pin that down (`brand direction` test):

- Brand-colour buttons (`bg-primary`, cobalt) and brand-colour accents in headings (`text-brand-text`), short gold or cobalt rules (`bg-gold`, `bg-primary`).
- Tinted bands and panels (`bg-brand-subtle`, `bg-gold-subtle`) and the navy band (`band-navy`, the surface-navy tokens) with light text.
- The stage (`apps/website/src/ui/stage.tsx`): the `stage-*` colours, with its grid drawn as an inline SVG `<pattern>` (never a CSS gradient).
- The four named shadows: `shadow-float` (menus, popovers, dialogs), `shadow-raised` (resting cards, secondary buttons), `shadow-brand` (the primary button), `shadow-window` (product windows, the mega menu).
- The two-tone glyph family (`apps/website/src/ui/glyph.tsx`): frameless, `currentColor` strokes with one 18% tone shape. Icons are not put in tinted tiles any more (owner, v5.6.6); The old `ui/icon-tile.tsx` is deleted.
- Illustrations are gone: pages show real artefacts instead (product windows, code windows, dashboard screenshots; `ui/window.tsx`, `ui/code-window.tsx`, `ui/stage.tsx`). `components/illustrations/` is deleted.
- Real dashboard screenshots (`apps/website/public/shots/`, captured with `scripts/evidence/shots.mjs`) in a 1px frame with 8px corners.

Still forbidden, unchanged: gradients (brand and stage colours included), glow and any shadow outside the four tokens, glass and blur, radii of 12px and more, hover transforms, attention animations, raw colours.

## Strict paths and the ratchet

- **Strict paths** (zero tolerance; the list lives in `STRICT_PATHS` of `scripts/design-lint.config.mjs`): `apps/website/src/ui/**`, `apps/website/src/app/design/**`, `apps/website/src/app/docs/**`, `apps/website/src/components/docs/**`, `apps/website/content/docs/**`, `packages/ui/**`. Any violation fails the run, except `rounded-full` and `mono-outside-code`, which only feed the ratchet (see above).
- **Everything else is a ratchet.** `scripts/design-lint.baseline.json` stores the current count per app and per rule. The run fails when a count is higher than its baseline, and also when it is lower: a stale baseline leaves headroom that lets a new violation in. After fixing violations run `node scripts/design-lint.mjs --update-baseline` and commit the baseline. Scope: every .tsx, .ts, .jsx, .css and .mdx file under `apps/website/`, `apps/admin-ui/` and `packages/ui/`, except `node_modules`, `.next`, `.turbo`, test files (`*.test.*`, `*.spec.*`, `*.d.ts`) and, outside strict paths, `__tests__`, `__mocks__` and `fixtures` folders.

After you remove violations, lower the baseline and commit it:

```
node scripts/design-lint.mjs --update-baseline
```

`--update-baseline` only ever lowers numbers. If a number would go up it refuses and exits with 1. Raising one on purpose needs `--force-raise <rule-id>` and a reason in the commit message; do not use it to hide new violations.

## Moving a directory into the strict list

1. Make the directory clean: `node scripts/design-lint.mjs --path 'apps/website/src/components/**' --list`.
2. Add its glob to `STRICT_PATHS` at the top of `scripts/design-lint.config.mjs` (for example `'apps/website/src/components/**'`).
3. Run `node scripts/design-lint.mjs --update-baseline`. The ratchet counts for that directory drop out of the baseline.
4. Commit the config and the baseline together.

Other settings in the same file: the primitive folders, the words that mark a file as a code component, the banned phrases for the website, and the app folders.

## Disabling one line

Add a trailing comment on the same line as the violation. The reason after `--` is mandatory; without it the violation stays and the comment itself is reported as `disable-reason`.

```tsx
<div className="bg-[#4285F4]" /> {/* design-lint-disable-line raw-hex -- third-party brand colour */}
```

```ts
const observer = new IntersectionObserver(load); // design-lint-disable-line scroll-reveal -- lazy loading, not a reveal effect
```

Several rules: `design-lint-disable-line raw-hex, shadow -- reason`. A comment silences only the named rules on its own line.

## Known limits of the scanner

- It is a token and declaration scanner, not a JSX parser. `//` after a colon (a URL) is not a comment, and regex literals are skipped, but a backtick in JSX text can still open a string that hides a later comment from comment stripping. Comments that are not blanked only cause extra hits, never missed ones.
- A bare `blur` counts only in class context (`className="blur"`, `cn("blur")`), not as an event name.
- Uppercase and tracking are paired per quoted string, per brace group, per `cn()`/`cx()`/`clsx()`/`twMerge()` call and per line that opens no element.
- Only `.tsx`, `.ts`, `.jsx`, `.css` and `.mdx` are scanned (not `.js`, `.mjs`, `.scss`, `.html`). A disable directive counts only inside a real comment.
- Bare words can be false positives in prose or identifiers (`gradient`, `shadow`, a `#123` anchor in text); use a disable comment with the reason.
- `raw-element` is not reported inside the primitive folders (`apps/website/src/ui`, ...), by design: the primitives are where `<button>`, `<table>` and `<select>` are written once. A raw element in a new primitive file there is therefore not flagged.
- Scope widening and new rules move the baseline up once, with `--update-baseline --force-raise <rule-id>`; say why in the commit.

## Tour anchor guard

`apps/admin-ui/scripts/check-tours.js` fails on a tour step whose anchor is missing, on an anchor that exists only in a comment or inside another string (a template string holding `data-tour="..."` is not an attribute), and on any anchor listed in `apps/admin-ui/scripts/preserved-anchors.json` that has left the source. That list holds the anchors no tour uses yet (the `shell-*`, `project-shell-nav-*` and other ones the redesign must keep, plan 4.4). Remove an entry only on purpose.
