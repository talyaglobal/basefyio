# @basefyio/ui

The basefyio design foundation: tokens, a Tailwind 3.4 preset, scoped base styles and the
font families. No React and no build step; apps consume it as source through
`"@basefyio/ui": "file:../../packages/ui"` (private, not published).

| File | What it is |
|---|---|
| `tokens.json` | **Single source of truth**: palette (hex, light and dark), variable mapping, non-colour tokens, type scale |
| `tokens.css` | Generated. Variables on `:root` (light) and `.dark` (dark), for the day an app switches over. Not imported yet |
| `tokens-scoped.css` | Generated. The same variables under `.bf-scope` (see below), so new work lives beside the old look |
| `tokens.cjs`, `tokens.d.ts` | Generated. Hex constants for JavaScript (OG images, emails): `require('@basefyio/ui/tokens').colors.light.link` |
| `apps/mobile/**` | Generated. Swift and Kotlin constants and the launch colours of the mobile apps; the list of colours they get is in `scripts/native-tokens.mjs` |
| `base.css` | Base styles for new work, all under `.bf-scope`: fonts, mono rules, selection, focus ring, reduced motion |
| `fonts.css`, `fonts/` | Inter, Manrope and Source Code Pro (variable woff2, OFL 1.1); see `fonts/README.md` |
| `fonts-i18n.css` | Latin Extended, Cyrillic, Devanagari and Arabic faces, fetched only when needed, and the font stacks per language |
| `tailwind-preset.cjs` | Tailwind preset that only adds names (see below) |

## Scope

`tokens-scoped.css` and `base.css` apply only inside an element with the class `bf-scope`:
light by default; dark under `.dark .bf-scope`, `.bf-scope.dark` or `.bf-scope[data-theme='dark']`;
`.bf-scope[data-theme='light']` forces light even inside `.dark`.

## Colour tokens

Variables hold `H S% L%` triples; use them as `hsl(var(--x))` or `hsl(var(--x) / 0.5)`.

Brand identity: cobalt is the primary fill, text is navy ink on white or blue-tinted grounds, one
gold accent, and a navy surface for footers, hero bands and sign-in panels. All flat fills: no
gradients, no glow, no glass. Shadows are four named tokens (below), never ad-hoc values.

| Variable | Step | Light | Dark | Role |
|---|---|---|---|---|
| `--background`, `--card` | n1 | `#FFFFFF` | `#0B1220` | App ground |
| `--subtle` | n2 | `#F5F8FC` | `#101A2E` | Subtle ground, code blocks |
| `--muted`, `--secondary` | n3 | `#EBF1FA` | `#16223A` | Component ground |
| `--hover`, `--accent` | n4 | `#E1EAF7` | `#1D2B48` | Hover surface (`accent` stays the shadcn hover surface; the gold accent is `--gold`) |
| `--active` | n5 | `#D7E1F0` | `#23345A` | Active / pressed surface |
| `--border` | n6 | `#DCE3EE` | `#243350` | Hairline, decorative only |
| `--border-strong` | n7 | `#C5CFDF` | `#34466A` | Stronger rule, decorative only |
| `--input` | n8 | `#7D8AA3` | `#6A7C9E` | Control edge: the only border of inputs, selects, checkboxes (≥ 3:1) |
| `--faint` | n9 | `#5E6B85` | `#8796B3` | Icons, placeholder |
| `--muted-foreground` | n11 | `#4A5878` | `#A9B7D0` | Secondary text (7.1:1 / 9.2:1) |
| `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` | n12 | `#0B1B3A` | `#EAF0FA` | Navy ink: text and headings |
| `--popover` | n1 / n2 | `#FFFFFF` | `#101A2E` | Floating layers |
| `--primary`, `--brand`, `--chart-1` | brand | `#0047AB` | `#4C86F0` | Brand fill: primary buttons |
| `--primary-foreground`, `--brand-foreground` | on-brand | `#FFFFFF` | `#0B1B3A` | Text on the brand fill (8.4:1 / 4.9:1) |
| `--brand-hover` / `--brand-active` | | `#003A8C` / `#002F73` | `#5E93F2` / `#7AA6F5` | Brand fill hover / pressed (dark gets lighter so the navy text keeps its contrast) |
| `--link`, `--ring`, `--brand-text` | cobalt | `#0047AB` | `#8FB4FF` | Links, focus ring, selected-tab rule, checked control |
| `--brand-subtle` | brand-tint | `#EAF1FC` | `#13244A` | Brand tint |
| `--selected`, `--brand-subtle-strong` | cobalt-tint | `#D5E3F8` | `#1B3266` | Selection fill, strong brand tint |
| `--brand-border` | brand-edge | `#A9C3EE` | `#2E4F8F` | Edge of brand tints, decorative only |
| `--gold` / `--gold-hover` | | `#F2B707` / `#D9A406` | `#F2B707` / `#FFC933` | Gold accent fill, one per view |
| `--gold-foreground` | gold-ink | `#2B2000` | `#2B2000` | Text on gold (≥ 7:1) |
| `--gold-subtle` / `--gold-border` / `--gold-text` | | `#FFF6DA` / `#EBCB6A` / `#6B4B00` | `#2A2209` / `#6B5414` / `#F2C94C` | Gold tint, its edge, gold-family text |
| `--surface-navy` / `--surface-navy-hover` | navy | `#0B1B3A` / `#142850` | `#14254A` / `#1B3160` | Navy brand surface |
| `--surface-navy-foreground` / `-muted` / `-accent` | | `#EAF0FA` / `#A9B7D0` / `#8FB4FF` | same | Text, secondary text, links on navy |
| `--surface-navy-border` | navy-edge | `#22355E` | `#2A3E6A` | Hairline on navy, decorative only |

Tones: `--{tone}` (solid fill), `--{tone}-foreground` (text on the solid, n1), `--{tone}-subtle`
(tinted fill), `--{tone}-border` (decorative edge of the tint), `--{tone}-text`.

| Tone | Text = solid (light / dark) | Subtle (light / dark) | Border |
|---|---|---|---|
| success | `#0B5D2A` / `#7CD591` | `#E5F7E7` / `#0F2A22` | 30% from the tint to the text: `#A4C9AE` / `#305D43` |
| warning | `#724400` / `#E9B452` | `#FAF0DC` / `#2B230F` | 30% from the tint to the text: `#D1BC9A` / `#644F23` |
| danger | `#94020D` / `#FE8C80` | `#FFEBE7` / `#33181E` | 30% from the tint to the text: `#DFA5A6` / `#703B3B` |
| info | n11 | n3 | n7 |
| neutral | n12 | n3 | n6 |

"30% from the tint to the text" is each 8-bit sRGB channel of the tint moved 30% of the way to
the text colour, rounded (`{ "mix": [tint, text, 0.3] }` in `tokens.json`). Info is neutral on
purpose: blue always means "brand or interactive". `--destructive` / `--destructive-foreground` alias danger.

Syntax (no blue): `--syntax-keyword`, `--syntax-string`, `--syntax-number`, `--syntax-function`,
`--syntax-comment`. Charts, hues far apart for colour-blind readers: `--chart-1` cobalt,
`--chart-2` teal (`#0B7A70` / `#3CC2B4`), `--chart-3` gold (`#9A6B00` / `#F2B707`), `--chart-4`
violet (`#7B4FD0` / `#B69AF5`), `--chart-5` rose (`#C8366B` / `#F27BA5`), `--chart-6` slate
(`#5E6B85` / `#A9B7D0`); each ≥ 3:1 on the ground and the subtle ground in both themes.

Other variables: `--radius` 12px (scale xs 4, sm 6, md 8, lg 12; nothing larger in new code),
`--shadow-float`, `--shadow-raised`, `--shadow-brand`, `--shadow-window`, `--scrim` (dialog backdrop, a full colour value), `--control-xs` 24px,
`--control-sm` 28px, `--control` 32px, `--control-lg` 40px, `--duration-fast` 110ms,
`--duration-moderate` 150ms.

## Rules that matter

- **Cobalt is the brand**: the primary button fill, links, selection, focus, the selected-tab rule
  and checked controls. Headings stay navy ink; the logo stays one colour (ink or reversed).
- **Gold once per view**, as a flat fill with `gold-foreground` text, or as the gold tint. Never a
  link, never a warning (warning is its own tone).
- **Navy surface** (`bg-surface-navy`) for footers, hero bands and sign-in side panels, with the
  `surface-navy-*` text colours only.
- **Borders**: `--border` / `--border-strong` are decorative. `--input` is the only control edge.
- **Four named shadows, nothing else**: `shadow-float` for floating layers (menu, popover, dialog,
  toast); `shadow-raised` for resting cards and secondary buttons; `shadow-brand` for the primary
  button; `shadow-window` for product windows and the website's mega menu.
- **Stage** (website only): one saturated cobalt panel per page (`bg-stage`, `text-stage-foreground`,
  `text-stage-muted`, decorative `stage-line`, `bg-stage-chip` for pills and tab tracks).
- **Named sizes only**: `text-caption` (12/16, 500), `text-body-sm` (13/20), `text-body` (14/20),
  `text-title-sm` (16/24, 600), `text-title` (20/28, 600), `text-code` (14/22), `text-prose`
  (16/26), `text-prose-lg` (17/28), `text-lead` (19/30), `text-doc-h3` (17/26, 600), `text-doc-h2`
  (22/30, 600), `text-doc-h1` (32/40, 600), `text-site-h2` (28/34, 600), `text-site-h2-lg` (36/42, 600, section headings from md), `text-site-h1` (48/52, 600), `text-display-sm` (40/44, 600, hero headline below md), `text-display` (64/68, 600, marketing hero headline only).
  Weights 400, 500, 600 only. Sentence case; no uppercase-with-tracking labels.
- **Mono** for code and machine text only, at 0.96em, ligatures off. Tabular numerals only in
  tables and numeric columns; no slashed zero on the sans.

## Tailwind preset

`presets: [require('@basefyio/ui/tailwind-preset')]` (or `import uiPreset from '@basefyio/ui/tailwind-preset'`).
It only adds names: colours `subtle`, `hover`, `active`, `faint`, `link`, `selected`,
`border-strong`, `syntax-{keyword,string,number,function,comment}`, `chart-{1..6}`, `brand`
(`DEFAULT`, `foreground`, `hover`, `active`, `subtle`, `subtle-strong`, `border`, `text`), `gold`
(`DEFAULT`, `foreground`, `hover`, `subtle`, `border`, `text`), `surface-navy` (`DEFAULT`,
`foreground`, `muted`, `accent`, `border`, `hover`), `stage` (`DEFAULT`, `foreground`, `muted`,
`line`, `chip`), the tones
`success`, `warning`, `danger`, `info`, `neutral` (`DEFAULT`, `foreground`, `subtle`, `border`,
`text`); the named font sizes above; `h-`/`w-control-xs|control-sm|control|control-lg`;
`shadow-float`, `shadow-raised`, `shadow-brand`, `shadow-window`; `duration-fast` (110ms) and `duration-moderate` (150ms); `font-bf-sans`,
`font-bf-mono`. It also keeps the colours `subtle` and `brand` out of the shadow-colour utilities, because
apps/website had a `shadow-subtle` and `shadow-brand` is a shadow, not a colour. apps/website uses the preset; apps/admin-ui adopts
it in the dashboard phase (it has different values under some of these names today).

## Material roles (`md-*`)

The M3 colour roles map onto the existing steps; there is no second token system.
`--md-surface` and `--md-surface-container-lowest|low|(default)|high|highest` are the grounds
n1..n5 (no new tint); `--md-on-surface` is the ink, `--md-on-surface-variant` the secondary text,
`--md-outline-variant` the strong rule, `--md-primary-container` the cobalt tint, `--md-error*` the
danger steps. New steps: `--md-primary` (light = brand; dark a lighter cobalt so the navy label keeps
4.5:1 under a state layer), `--md-on-primary-container`, `--md-secondary-container` (tonal button,
selected filter chip), `--md-outline` (3:1 on every surface: outlined buttons and chips) and the
inverse set for the snackbar (`--md-inverse-surface`, `--md-inverse-on-surface`, `--md-inverse-primary`).
Tailwind names: `bg-md-surface-container-low`, `text-md-on-surface`, `border-md-outline`, ...

State layers are opacities, not colours: `--md-state-hover` 0.08, `--md-state-focus` 0.1,
`--md-state-pressed` 0.1, `--md-state-dragged` 0.16, drawn as `currentColor` over the ground.
The pointer ripple uses `--md-ripple-opacity` and `--md-ripple-duration` (300ms) and is off under
`prefers-reduced-motion`. Easing: `ease-md-standard`, `ease-md-decelerate`. Type roles
`text-md-headline-small` ... `text-md-label-small`; `label-small` is sentence-case Inter 12/16, never
mono uppercase. `check-contrast.mjs` covers every on-role on its role, text on every surface
container, the 8% and 10% state-layer composites and the outline at 3:1, in both themes.

## Regenerate

```sh
node packages/ui/scripts/build-tokens.mjs           # after editing tokens.json
node packages/ui/scripts/build-tokens.mjs --check   # fails if a generated file is stale
node packages/ui/scripts/check-contrast.mjs         # WCAG 2.x pairs, fails below the minimum
```

The generator writes each colour with the fewest decimals that convert back to exactly the
source hex and fails if one does not. Fonts: see `fonts/README.md`.
