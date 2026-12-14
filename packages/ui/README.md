# @basefyio/ui

The basefyio design foundation: tokens, a Tailwind 3.4 preset, scoped base styles and the
two font families. No React and no build step; apps consume it as source through
`"@basefyio/ui": "file:../../packages/ui"` (private, not published).

| File | What it is |
|---|---|
| `tokens.json` | **Single source of truth**: palette (hex, light and dark), variable mapping, non-colour tokens, type scale |
| `tokens.css` | Generated. Variables on `:root` (light) and `.dark` (dark), for the day an app switches over. Not imported yet |
| `tokens-scoped.css` | Generated. The same variables under `.bf-scope` (see below), so new work lives beside the old look |
| `tokens.cjs`, `tokens.d.ts` | Generated. Hex constants for JavaScript (OG images, emails): `require('@basefyio/ui/tokens').colors.light.link` |
| `base.css` | Base styles for new work, all under `.bf-scope`: fonts, mono rules, selection, focus ring, reduced motion |
| `fonts.css`, `fonts/` | Schibsted Grotesk and JetBrains Mono (variable woff2, weight 400–700, OFL 1.1); see `fonts/README.md` |
| `tailwind-preset.cjs` | Tailwind preset that only adds names (see below) |

## Scope

`tokens-scoped.css` and `base.css` apply only inside an element with the class `bf-scope`:
light by default; dark under `.dark .bf-scope`, `.bf-scope.dark` or `.bf-scope[data-theme='dark']`;
`.bf-scope[data-theme='light']` forces light even inside `.dark`.

## Colour tokens

Variables hold `H S% L%` triples; use them as `hsl(var(--x))` or `hsl(var(--x) / 0.5)`.

| Variable | Step | Light | Dark | Role |
|---|---|---|---|---|
| `--background`, `--card` | n1 | `#FBFAF8` | `#11100F` | App ground |
| `--subtle` | n2 | `#F6F4F1` | `#181715` | Subtle ground |
| `--muted`, `--secondary` | n3 | `#EEECE9` | `#201F1D` | Component ground |
| `--hover`, `--accent` | n4 | `#E7E5E1` | `#272624` | Hover surface (`accent` is kept only for existing classes; it is never cobalt) |
| `--active` | n5 | `#DFDDD8` | `#2F2D2B` | Active / pressed surface |
| `--border` | n6 | `#D6D4CF` | `#383633` | Hairline, decorative only |
| `--border-strong` | n7 | `#C4C1BA` | `#47453F` | Stronger rule, decorative only |
| `--input` | n8 | `#807D76` | `#75726C` | Control edge: the only border of inputs, selects, checkboxes (≥ 3:1) |
| `--faint` | n9 | `#6B6862` | `#8A8781` | Icons, placeholder |
| `--muted-foreground` | n11 | `#55524C` | `#B6B4AF` | Secondary text |
| `--foreground`, `--primary`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` | n12 | `#191713` | `#EEEDEA` | Primary text, primary button fill |
| `--primary-foreground` | n1 | `#FBFAF8` | `#11100F` | Text on the primary fill |
| `--popover` | n1 / n2 | `#FBFAF8` | `#181715` | Floating layers |
| `--link`, `--ring` | cobalt | `#0047AB` | `#90AEFE` | Link text, focus ring, selected-tab rule, checked control |
| `--selected` | cobalt tint | `#E6EEFB` | `#182448` | Selection fill |

Tones: `--{tone}` (solid fill), `--{tone}-foreground` (text on the solid, n1), `--{tone}-subtle`
(tinted fill), `--{tone}-border` (decorative edge of the tint), `--{tone}-text`.

| Tone | Text = solid (light / dark) | Subtle (light / dark) | Border |
|---|---|---|---|
| success | `#0B5D2A` / `#7CD591` | `#E5F7E7` / `#132717` | 30% from the tint to the text: `#A4C9AE` / `#335B3C` |
| warning | `#724400` / `#E9B452` | `#FAF0DC` / `#2C1F09` | 30% from the tint to the text: `#D1BC9A` / `#654C1F` |
| danger | `#94020D` / `#FE8C80` | `#FFEBE7` / `#321A17` | 30% from the tint to the text: `#DFA5A6` / `#6F3C37` |
| info | n11 | n3 | n7 |
| neutral | n12 | n3 | n6 |

"30% from the tint to the text" is each 8-bit sRGB channel of the tint moved 30% of the way to
the text colour, rounded (`{ "mix": [tint, text, 0.3] }` in `tokens.json`). Info is neutral on
purpose: blue always means "interactive". `--destructive` / `--destructive-foreground` alias danger.

Syntax (no blue): `--syntax-keyword`, `--syntax-string`, `--syntax-number`, `--syntax-function`,
`--syntax-comment`. Charts: `--chart-1` ink, `--chart-2` cobalt, `--chart-3` teal (function),
`--chart-4` rust (number), `--chart-5` plum (keyword), `--chart-6` green (string); each ≥ 3:1 on
the background in both themes.

Other variables: `--radius` 12px (scale xs 4, sm 6, md 8, lg 12; nothing larger in new code),
`--shadow-float`, `--scrim` (dialog backdrop, a full colour value), `--control-xs` 24px,
`--control-sm` 28px, `--control` 32px, `--control-lg` 40px, `--duration-fast` 110ms,
`--duration-moderate` 150ms.

## Rules that matter

- **Cobalt only for links, selection and focus** (and the selected-tab rule, checked controls).
  Never a button fill, heading, icon or logo colour.
- **Borders**: `--border` / `--border-strong` are decorative. `--input` is the only control edge.
- **One shadow**: `shadow-float`, for floating layers only (menu, popover, dialog, toast).
- **Named sizes only**: `text-caption` (12/16, 500), `text-body-sm` (13/20), `text-body` (14/20),
  `text-title-sm` (16/24, 600), `text-title` (20/28, 600), `text-code` (14/22), `text-prose`
  (16/26), `text-prose-lg` (17/28), `text-lead` (19/30), `text-doc-h3` (17/26, 600), `text-doc-h2`
  (22/30, 600), `text-doc-h1` (32/40, 600), `text-site-h2` (28/34, 600), `text-site-h1` (48/52, 600).
  Weights 400, 500, 600 only. Sentence case; no uppercase-with-tracking labels.
- **Mono** for code and machine text only, at 0.96em, ligatures off. Tabular numerals only in
  tables and numeric columns; no slashed zero on the sans.

## Tailwind preset

`presets: [require('@basefyio/ui/tailwind-preset')]` (or `import uiPreset from '@basefyio/ui/tailwind-preset'`).
It only adds names: colours `subtle`, `hover`, `active`, `faint`, `link`, `selected`,
`border-strong`, `syntax-{keyword,string,number,function,comment}`, `chart-{1..6}`, the tones
`success`, `warning`, `danger`, `info`, `neutral` (`DEFAULT`, `foreground`, `subtle`, `border`,
`text`); the named font sizes above; `h-`/`w-control-xs|control-sm|control|control-lg`;
`shadow-float`; `duration-fast` (110ms) and `duration-moderate` (150ms); `font-bf-sans`,
`font-bf-mono`. It also keeps the colour `subtle` out of the shadow-colour utilities, because
apps/website already has a `shadow-subtle`. apps/website uses the preset; apps/admin-ui adopts
it in the dashboard phase (it has different values under some of these names today).

## Regenerate

```sh
node packages/ui/scripts/build-tokens.mjs           # after editing tokens.json
node packages/ui/scripts/build-tokens.mjs --check   # fails if a generated file is stale
node packages/ui/scripts/check-contrast.mjs         # WCAG 2.x pairs, fails below the minimum
```

The generator writes each colour with the fewest decimals that convert back to exactly the
source hex and fails if one does not. Fonts: see `fonts/README.md`.
