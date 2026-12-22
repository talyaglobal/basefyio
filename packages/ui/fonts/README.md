# Fonts

All files are unchanged copies from Fontsource packages (`@fontsource-variable/*`), all variable
(weight axis) and all under the SIL Open Font License 1.1 (`LICENSE-*.txt`). The product uses weights
400, 450 (body, Inter only), 500 and 600.

| File | Family | Subset | Use |
|---|---|---|---|
| `Inter-Variable`, `Inter-Italic-Variable` | Inter | Latin | UI and body text, every surface |
| `Inter-LatinExt-Variable`, `Inter-LatinExt-Italic-Variable` | Inter | Latin Extended | on demand |
| `Inter-Cyrillic-Variable`, `Inter-Cyrillic-Italic-Variable` | Inter | Cyrillic | on demand |
| `Manrope-Variable` | Manrope | Latin | Headings on the website |
| `Manrope-LatinExt-Variable`, `Manrope-Cyrillic-Variable` | Manrope | Latin Extended, Cyrillic | on demand |
| `SourceCodePro-Variable`, `SourceCodePro-Italic-Variable` | Source Code Pro | Latin | Code, ids, mono labels |
| `SourceCodePro-LatinExt-Variable`, `SourceCodePro-LatinExt-Italic-Variable` | Source Code Pro | Latin Extended | on demand |
| `SourceCodePro-Cyrillic-Variable` | Source Code Pro | Cyrillic | on demand, upright and italic |
| `NotoSansDevanagari-Variable` | Noto Sans Devanagari | Devanagari | Hindi pages only |
| `NotoSansArabic-Variable` | Noto Sans Arabic | Arabic | Arabic pages only |

Versions: `@fontsource-variable/inter`, `manrope`, `source-code-pro` and `noto-sans-devanagari` 5.3.2;
`noto-sans-arabic` 5.3.1 (its newest). In each package the file is `files/<family>-<subset>-wght-<style>.woff2`.

The Cyrillic italic file of Source Code Pro is not here: it holds no Cyrillic letters (6 characters).
The upright file is declared for italic too.

## How they load

- **Latin**: `next/font/local` in the root layout of each app. Inter and Manrope are preloaded.
- **Latin Extended and Cyrillic**: `@font-face` rules in `../fonts-i18n.css` with the `unicode-range`
  Fontsource publishes. They have the same family name, weight range and style as the faces next/font
  emits, so the browser treats them as one family and fetches a file only when the page shows a
  character from it. next/font names the family after the constant (`Inter`, `Manrope`,
  `SourceCodePro`): do not rename those constants without this file. The `declarations` option of
  next/font, the other way to set a `unicode-range`, is not applied by Turbopack.
- **Devanagari and Arabic**: also in `../fonts-i18n.css`, but only the stacks of `.bf-scope:lang(hi)` and
  `.bf-scope:lang(ar)` name them.
- **Chinese, Japanese, Korean**: no files; `.bf-scope:lang(zh|ja|ko)` adds the system fonts.

`node packages/ui/scripts/check-fonts.mjs` (in CI) reads the character map of every file and fails when a
letter of a supported language is missing, an on-demand file claims English text, or the names drift.
Run it after adding a language (add its alphabet there) or updating a file.
