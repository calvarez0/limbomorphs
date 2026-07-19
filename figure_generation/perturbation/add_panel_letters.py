"""Add black cell borders and bold panel letters (a-i) to the perturbation figure.

Takes the 3x3 grid rendered by render.py (v5_v5_charter_v2.png) and stamps
each cell with the same border/letter style as the complexifying figure:
2-3px black frames and DejaVu Sans Bold letters at the bottom-left corner.
A thin white halo keeps letters legible over dark content.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont
from matplotlib import font_manager

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_IN = os.path.join(HERE, 'output', 'v5_font_options', 'v5_v5_charter_v2.png')
DEFAULT_OUT = os.path.join(HERE, 'output', 'v5_v5_charter_v3.png')

# outer bounding boxes of the nine cells' frames, measured in pixels
CELL_XS = [(141, 914), (955, 1728), (1769, 2542)]
CELL_YS = [(127, 901), (948, 1721), (1768, 2542)]

FONT_SIZE = 58
INSET_X = 30   # glyph left edge, from cell border
INSET_Y = 39   # glyph bottom edge, from cell bottom border


def main(in_path=DEFAULT_IN, out_path=DEFAULT_OUT):
    font_path = font_manager.findfont('DejaVu Sans:bold')
    font = ImageFont.truetype(font_path, FONT_SIZE)

    im = Image.open(in_path).convert('RGB')
    draw = ImageDraw.Draw(im)

    letters = iter('abcdefghi')
    for y0, y1 in CELL_YS:
        for x0, x1 in CELL_XS:
            draw.rectangle([x0, y0, x1, y1], outline=(0, 0, 0), width=3)
            ch = next(letters)
            l, t, r, b = font.getbbox(ch)
            draw.text((x0 + INSET_X - l, y1 - INSET_Y - b), ch, font=font,
                      fill=(0, 0, 0), stroke_width=7, stroke_fill=(255, 255, 255))

    im.save(out_path)
    print('saved', out_path)


if __name__ == '__main__':
    main(*sys.argv[1:3])
