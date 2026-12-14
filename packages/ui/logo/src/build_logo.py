"""Build the basefyio logo files from the Schibsted Grotesk variable font.

usage: python -I build_logo.py <SchibstedGrotesk[wght].ttf> <output-dir>

Needs fontTools and uharfbuzz. The font is licensed under the SIL Open Font License 1.1,
which permits outlines derived from it to be used in a logo.

Wordmark: the word "basefyio", weight 600, tracking -0.012 em, converted to outlines.
Mark: the letter b (weight 600) standing on a baseline rule that starts flush with the
stem and runs on to the right, drawn on a 32 unit grid. "base" is the baseline.
"""
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

WEIGHT = 600
TRACKING_EM = -0.012
INK = "#191713"       # neutral step 12, light theme
INK_DARK = "#EEEDEA"  # neutral step 12, dark theme
PAPER = "#FBFAF8"     # neutral step 1, light theme

# Mark geometry on the 32 grid.
GRID = 32
B_HEIGHT = 20      # baseline to the top of the ascender
BASELINE = 25
LEFT = 5           # left edge of the stem and of the rule
RULE_END = 29
RULE = 2           # 1 px at 16 px
# The glyph's spur leaves an empty wedge between the right edge of the stem (x 8.12, y 22.15 to
# the baseline) and the outer curve of the bowl, just above the rule; at 16 and 24 px it shows
# as a light speck. The triangle (8.12, 22.15) (12.83, 25.34) (8.12, 25.34) (grid units, taken
# from the b as drawn above) covers it and lies wholly inside stem + bowl stroke + wedge + rule.
# Its left side is moved 0.5 into the stem: two shapes that only touch along x 8.12 leave an
# anti-aliased seam there. It is its own <path>: as a second subpath of the b it could wind the
# other way and cancel under the nonzero rule.
NOTCH_FILL = ((7.62, 22.15), (8.12, 22.15), (12.83, 25.34), (7.62, 25.34))


def num(v):
    return ("%.2f" % v).rstrip("0").rstrip(".")


def outline(font, hbfont, text, transform_for):
    """Return (path data, bounds) for text; transform_for(x_units) gives the affine for a glyph."""
    upm = font["head"].unitsPerEm
    glyphs = font.getGlyphSet()
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(hbfont, buf, {"kern": True, "liga": False, "calt": False})
    svg = SVGPathPen(glyphs, ntos=num)
    bounds = BoundsPen(glyphs)
    x = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = font.getGlyphName(info.codepoint)
        t = transform_for(x + pos.x_offset)
        glyphs[name].draw(TransformPen(svg, t))
        glyphs[name].draw(TransformPen(bounds, t))
        x += pos.x_advance + TRACKING_EM * upm
    return svg.getCommands(), bounds.bounds


def main():
    src, out = sys.argv[1], Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    font = instantiateVariableFont(TTFont(src), {"wght": WEIGHT}, inplace=False)
    upm = font["head"].unitsPerEm
    hbfont = hb.Font(hb.Face(hb.Blob.from_file_path(src)))
    hbfont.set_variations({"wght": WEIGHT})

    # Wordmark in 1/1000 em, y down, then moved so the ink box starts at 0 0.
    k = 1000.0 / upm
    _, (x0, y0, x1, y1) = outline(font, hbfont, "basefyio", lambda x: (k, 0, 0, -k, x * k, 0))
    d, _ = outline(font, hbfont, "basefyio", lambda x: (k, 0, 0, -k, x * k - x0, -y0))
    w, h = x1 - x0, y1 - y0
    baseline = -y0
    (out / "wordmark.svg").write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {num(w)} {num(h)}" fill="currentColor" role="img" aria-label="basefyio">'
        f'<path d="{d}"/></svg>\n'
    )

    # Mark: the b scaled to the grid, plus the rule.
    _, (bx0, by0, _bx1, _by1) = outline(font, hbfont, "b", lambda x: (k, 0, 0, -k, x * k, 0))
    s = B_HEIGHT / -by0

    def mark_body(scale=1.0, cx=GRID / 2, cy=GRID / 2):
        # scale about the centre of the grid (used by the maskable icon)
        def t(x):
            a = k * s * scale
            tx = (LEFT - bx0 * s + x * k * s - cx) * scale + cx
            ty = (BASELINE - cy) * scale + cy
            return (a, 0, 0, -a, tx, ty)
        bd, _ = outline(font, hbfont, "b", t)
        rx = (LEFT - cx) * scale + cx
        ry = (BASELINE - cy) * scale + cy
        notch = "M" + "L".join(f"{num((x - cx) * scale + cx)} {num((y - cy) * scale + cy)}" for x, y in NOTCH_FILL) + "Z"
        return (
            f'<path d="{bd}"/><path d="{notch}"/>'
            f'<rect x="{num(rx)}" y="{num(ry)}" width="{num((RULE_END - LEFT) * scale)}" height="{num(RULE * scale)}"/>'
        )

    head = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {GRID} {GRID}"'
    (out / "mark.svg").write_text(f'{head} fill="currentColor" role="img" aria-label="basefyio">{mark_body()}</svg>\n')
    (out / "favicon.svg").write_text(
        f'{head}><style>g{{fill:{INK}}}@media (prefers-color-scheme:dark){{g{{fill:{INK_DARK}}}}}</style><g>{mark_body()}</g></svg>\n'
    )
    (out / "icon-tile.svg").write_text(
        f'{head}><rect width="{GRID}" height="{GRID}" fill="{INK}"/><g fill="{PAPER}">{mark_body()}</g></svg>\n'
    )
    (out / "icon-maskable.svg").write_text(
        f'{head}><rect width="{GRID}" height="{GRID}" fill="{INK}"/><g fill="{PAPER}">{mark_body(scale=0.68)}</g></svg>\n'
    )
    print(f"wordmark {num(w)} x {num(h)} (ratio {w / h:.3f}), baseline at {num(baseline)} ({baseline / h:.1%} of the height)")
    print(f"mark: b scale {s:.5f}, stem {121 * k / k * s:.2f} grid units (approx), rule {RULE}")


main()
