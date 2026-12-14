# Fonts

| File | Family | Size | SHA-256 |
|---|---|---|---|
| `SchibstedGrotesk-Variable.woff2` | Schibsted Grotesk, upright | 57,208 B | `937aa5f7788e4441b86c7865c4bdf9e547dc32ac6d950b4030286b59ee532c9b` |
| `SchibstedGrotesk-Italic-Variable.woff2` | Schibsted Grotesk, italic | 61,108 B | `d4bc35cf6269e4cbb24da29b33593ec7e66f053bf81789cf5ef4e268c2e20233` |
| `JetBrainsMono-Variable.woff2` | JetBrains Mono, upright | 36,916 B | `9f1f82240167d4d4233ca857a24c857d8ac8ca668b00275a41b7539566b2847d` |
| `JetBrainsMono-Italic-Variable.woff2` | JetBrains Mono, italic | 38,980 B | `ab289295dfe3a7898ac2a12795bdf92ee9ccba6e065e51f108d4f7b223a7002a` |

The two Schibsted Grotesk files are byte-for-byte reproducible with the commands below
(`SOURCE_DATE_EPOCH` fixes the `head` timestamp). The JetBrains Mono files were built before
that variable was set, so a rebuild differs from them in `head.modified` only.

Both families are under the SIL Open Font License 1.1: `LICENSE-SchibstedGrotesk.txt`,
`LICENSE-JetBrainsMono.txt` (the upstream `OFL.txt` files, unchanged).

## Source

The variable TTFs of the [google/fonts](https://github.com/google/fonts) repository:

| Upstream file | Version (name ID 5) | SHA-256 of the downloaded TTF |
|---|---|---|
| `ofl/schibstedgrotesk/SchibstedGrotesk[wght].ttf` | 1.100 | `6ceeadf6be8e1fd7687011c7fa38ed0edd1abe967a0b73d97caec183552e823d` |
| `ofl/schibstedgrotesk/SchibstedGrotesk-Italic[wght].ttf` | 1.100 | `b49fedb6f3a2ff9b43e13351888641505dc8e5f300941e597eecbc3f52ba357b` |
| `ofl/jetbrainsmono/JetBrainsMono[wght].ttf` | 2.211 | `48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda` |
| `ofl/jetbrainsmono/JetBrainsMono-Italic[wght].ttf` | 2.211 | `85ae2a5cd3f56baf1ce1c21a851322c58e3d8fbe8e8ad4a4d090a820dd7fe558` |

## What was changed

- **Weight axis limited to 400–700** (upstream: Schibsted 400–900, JetBrains Mono 100–800).
  The product uses 400, 500 and 600.
- **Subset** to Basic Latin, Latin-1, Latin Extended-A (Turkish İ ı Ş ş Ğ ğ), spacing
  modifiers and combining marks (for `ccmp` / `mark`), general punctuation, currency signs,
  № and ™, arrows, and the common maths signs (∂ ∆ ∏ ∑ − ∕ ∙ √ ∞ ∫ ≈ ≠ ≤ ≥).
- **U+20BA (₺) removed from Schibsted Grotesk only**: its upstream glyph is drawn like ₤.
  The browser falls back to the system font for it. JetBrains Mono has no ₺ upstream.
- **Every layout feature kept** (`--layout-features='*'`). Schibsted Grotesk keeps `aalt calt
  case ccmp dlig dnom frac kern liga locl mark mkmk numr ordn pnum sups tnum zero`; JetBrains
  Mono keeps `aalt calt case ccmp frac locl mark ordn sinf subs sups zero`, which is everything
  it has upstream (a monospace font has no `tnum`, `pnum`, `kern` or `mkmk`).
- **Schibsted Grotesk `tnum` changes the digits only.** Upstream, its `tnum` lookup also swaps
  period, comma, colon, semicolon, `#` and `%` for forms on the digit width (1300 units), so
  tabular text read "50 , 000" and "5 . 5 . 2". `tnum_digits_only.py` (in this folder) removes
  those six substitutions before subsetting and keeps the ten digit ones; nothing else changes.
  Tabular numerals are still used only on numeric table cells and number inputs.
  The licence declares no Reserved Font Name, so the modified font keeps its name.

## Commands

fontTools 4.69.1 with brotli, in a Python virtual environment:

```sh
BASE="U+0020-007E,U+00A0-00FF,U+0100-017F,U+02B0-02FF,U+0300-036F,U+2000-206F,U+2116,U+2122,U+2190-21FF,U+2202,U+2206,U+220F,U+2211,U+2212,U+2215,U+2219,U+221A,U+221E,U+222B,U+2248,U+2260,U+2264,U+2265"
CUR_ALL="U+20A0-20CF"
CUR_SCHIBSTED="U+20A0-20B9,U+20BB-20CF"   # without U+20BA

export SOURCE_DATE_EPOCH=1797206400   # 2026-12-14T00:00:00Z, written into head.modified

build() { # <upstream ttf> <output woff2> <unicodes> [tnum]
  T="/tmp/${2%.woff2}"
  # 1. Limit the weight axis.
  python -I -m fontTools.varLib.instancer "$1" wght=400:700 -o "$T.ttf"
  # 2. Schibsted Grotesk only: tnum changes the ten digits, nothing else.
  if [ "$4" = tnum ]; then python -I tnum_digits_only.py "$T.ttf" "$T-tnum.ttf"; mv "$T-tnum.ttf" "$T.ttf"; fi
  # 3. Subset and compress.
  python -I -m fontTools.subset "$T.ttf" --unicodes="$3" \
    --layout-features='*' --flavor=woff2 --output-file="$2"
}

build "SchibstedGrotesk[wght].ttf"        SchibstedGrotesk-Variable.woff2        "$BASE,$CUR_SCHIBSTED" tnum
build "SchibstedGrotesk-Italic[wght].ttf" SchibstedGrotesk-Italic-Variable.woff2 "$BASE,$CUR_SCHIBSTED" tnum
build "JetBrainsMono[wght].ttf"           JetBrainsMono-Variable.woff2           "$BASE,$CUR_ALL"
build "JetBrainsMono-Italic[wght].ttf"    JetBrainsMono-Italic-Variable.woff2    "$BASE,$CUR_ALL"
```

Step 2 prints `tnum lookup 31: kept 10 (eight five four nine one seven six three two zero),
removed colon comma numbersign percent period semicolon` for each Schibsted file.

## Check

```sh
python -I -c "
from fontTools.ttLib import TTFont
import sys
for f in sys.argv[1:]:
    t = TTFont(f); cmap = t.getBestCmap()
    feats = {r.FeatureTag for tag in ('GSUB', 'GPOS') if tag in t for r in t[tag].table.FeatureList.FeatureRecord}
    print(f, sorted(feats), all(ord(c) in cmap for c in 'İıŞşĞğ'), 0x20BA in cmap, [(a.minValue, a.maxValue) for a in t['fvar'].axes])
" *.woff2
```

`tnum` on digits only, shaped with HarfBuzz (uharfbuzz; it reads TTF, so decompress the woff2
first with `TTFont(f); t.flavor = None; t.save(...)`): at `wght` 400 and 600 the ten digits share
one advance (1300 units upright, 1299/1300 italic), and `.` `,` `:` `;` `#` `%` have the same
glyph and advance with `tnum` on as without it. `liga`, `frac`, `case`, `sups`, `ordn`, `zero`,
`kern` and the Turkish letters shape as before.

## Loading

- Next.js (`next/font/local`): from `apps/website/src/app/layout.tsx` the path is
  `../../node_modules/@basefyio/ui/fonts/SchibstedGrotesk-Variable.woff2` (and the same folder
  for the others); set `variable: '--font-bf-sans'` / `'--font-bf-mono'`, `weight: '400 700'`.
- Anything else: `@basefyio/ui/fonts.css` (plain `@font-face`, `font-display: swap`).
