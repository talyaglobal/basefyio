"""Make the `tnum` feature of a font change the ten digits only.

Schibsted Grotesk's `tnum` lookup also swaps period, comma, colon, semicolon, number sign and
percent for forms on the digit width (1300 units), so with tabular numerals on, "50,000" and
"5.5.2" render with wide gaps around the punctuation. This keeps the substitutions whose input
is one of the glyphs mapped from U+0030-0039 and drops every other one from each single
substitution lookup the `tnum` feature uses. Nothing else in the font is touched (`pnum`,
`aalt` and the glyphs themselves stay; the subsetter later drops what is no longer reachable).

Usage (step 2 of the procedure in README.md):
    python -I tnum_digits_only.py <input.ttf> <output.ttf>
Prints what it removed; exits non-zero if the font has no `tnum` or a lookup it cannot edit.
"""

import sys

from fontTools.ttLib import TTFont


def main(src: str, dst: str) -> None:
    font = TTFont(src)
    cmap = font.getBestCmap()
    digits = {cmap[cp] for cp in range(0x30, 0x3A)}
    gsub = font["GSUB"].table
    indices = sorted(
        {i for rec in gsub.FeatureList.FeatureRecord if rec.FeatureTag == "tnum" for i in rec.Feature.LookupListIndex}
    )
    if not indices:
        sys.exit(f"{src}: no tnum feature")
    for i in indices:
        lookup = gsub.LookupList.Lookup[i]
        for sub in lookup.SubTable:
            if lookup.LookupType == 7:
                sub = sub.ExtSubTable
            if getattr(sub, "LookupType", lookup.LookupType) != 1:
                sys.exit(f"{src}: tnum lookup {i} is not a single substitution; edit by hand")
            dropped = sorted(g for g in sub.mapping if g not in digits)
            for g in dropped:
                del sub.mapping[g]
            kept = sorted(g for g in sub.mapping)
            print(f"{src}: tnum lookup {i}: kept {len(kept)} ({' '.join(kept)}), removed {' '.join(dropped) or 'none'}")
    font.save(dst)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: python -I tnum_digits_only.py <input.ttf> <output.ttf>")
    main(sys.argv[1], sys.argv[2])
