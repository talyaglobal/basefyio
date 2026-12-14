# basefyio logo

Two pieces, one colour.

| File | What it is | Where it goes |
|---|---|---|
| `wordmark.svg` | The word `basefyio`, Schibsted Grotesk 600, tracking -0.012 em, converted to outlines. Uses `currentColor`. | Anywhere the name is shown: site and dashboard header, e-mail header, documents, social images. |
| `mark.svg` | The letter b standing on a baseline rule that starts flush with the stem and runs on to the right. 32 unit grid. Uses `currentColor`. | Where there is no room for the name: collapsed navigation, avatars, loading states. |
| `favicon.svg` | The mark with fixed colours; switches to the light ink under `prefers-color-scheme: dark`. | Browser tab icon. |
| `icon-tile.svg` | The mark in paper colour on a full-bleed ink square. | App icons that cannot be transparent (Apple touch icon, push notification icon). The operating system rounds the corners; do not round them in the file. |
| `icon-maskable.svg` | Same, with the mark inside the safe zone. | `purpose: "maskable"` icons in the web manifest. |

The idea: "base" is the baseline, the line every letter stands on. The rule runs on past the letter because the baseline carries whatever is set on it next.

## Rules

- One colour. Ink (`--foreground`) on paper (`--background`), or the reverse. Never cobalt, never a tone colour, never a gradient, never an outline or shadow.
- There is no mark-plus-wordmark lockup. Use the wordmark, or the mark, never both side by side: the mark is the first letter of the wordmark and the pair reads as a stutter.
- No tile behind the mark in the interface. The tile exists only in the two app icon files.
- Clear space: the height of the letter x in the wordmark on every side of the wordmark; a quarter of the mark's width on every side of the mark.
- Minimum size: wordmark 12 px high (about 49 px wide); mark 16 px.
- Do not retype the wordmark in a font, stretch it, change the tracking, add a tagline to it, or draw the rule under the whole word.
- The name is always written `basefyio`: lowercase, one word.

## Measurements

- Wordmark view box `0 0 3926.45 961.52` (ratio 4.084 : 1). The baseline sits at y = 771.09, which is 80.2% of the height; align it to the baseline of neighbouring text, not to the bottom of the box.
- Mark view box `0 0 32 32`. Ascender top at y = 5, baseline at y = 25, rule 2 units thick from x = 5 to x = 29. At 16 px the rule is exactly one pixel. A second path fills the small wedge the glyph's spur leaves between the stem and the bowl above the rule: the triangle (8.12, 22.15) (12.83, 25.34) (8.12, 25.34), with its left side moved 0.5 into the stem so no anti-aliased seam shows along x = 8.12. It lies inside the stem, the bowl stroke and the rule, so it changes nothing else (`NOTCH_FILL` in the script).
- Colours in the fixed-colour files: ink `#191713`, light ink `#EEEDEA`, paper `#FBFAF8` (neutral steps 12 and 1 in `tokens.json`).

## Regenerating

The files are built from the upstream Schibsted Grotesk variable font (SIL Open Font License 1.1, which allows outlines in a logo). With Python, `fonttools` and `uharfbuzz` installed:

```sh
python -I packages/ui/logo/src/build_logo.py "SchibstedGrotesk[wght].ttf" packages/ui/logo
```

The upstream font is `ofl/schibstedgrotesk/SchibstedGrotesk[wght].ttf` in the `google/fonts` repository. Change the geometry in the constants at the top of the script, not in the SVG files.

## Status

A search for well-known marks of the same construction (lowercase b on an extended baseline) found none on 2026-12-14. That is a designer's check, not a trademark clearance.
