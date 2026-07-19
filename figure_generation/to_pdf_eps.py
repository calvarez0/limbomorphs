"""Convert a figure PNG to publication-ready PDF and EPS.

The PDF embeds the raster losslessly (Flate-compressed RGB, no JPEG
artifacts) at 300 DPI; alpha channels are flattened onto white. The EPS is
derived from the PDF with Ghostscript (requires `gs` on PATH).

Usage: python3 to_pdf_eps.py figure.png [output_dir]
"""
import os
import subprocess
import sys
import zlib

from PIL import Image

DPI = 300


def png_to_pdf(png_path, pdf_path):
    im = Image.open(png_path)
    if im.mode in ('RGBA', 'LA', 'P'):
        background = Image.new('RGB', im.size, 'white')
        background.paste(im.convert('RGBA'), mask=im.convert('RGBA').split()[3])
        im = background
    else:
        im = im.convert('RGB')
    w, h = im.size
    wpt, hpt = w * 72.0 / DPI, h * 72.0 / DPI
    raw = zlib.compress(im.tobytes(), 9)
    content = f'q {wpt:.4f} 0 0 {hpt:.4f} 0 0 cm /Im0 Do Q'.encode()

    objs = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {wpt:.4f} {hpt:.4f}] '
        f'/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>'.encode(),
        f'<< /Length {len(content)} >>'.encode() + b'\nstream\n' + content + b'\nendstream',
        f'<< /Type /XObject /Subtype /Image /Width {w} /Height {h} '
        f'/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode '
        f'/Length {len(raw)} >>'.encode() + b'\nstream\n' + raw + b'\nendstream',
    ]

    out = bytearray(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f'{i} 0 obj\n'.encode() + body + b'\nendobj\n'
    xref_pos = len(out)
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode()
    for off in offsets:
        out += f'{off:010d} 00000 n \n'.encode()
    out += (f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\n'
            f'startxref\n{xref_pos}\n%%EOF\n').encode()
    with open(pdf_path, 'wb') as f:
        f.write(bytes(out))


def main():
    png_path = sys.argv[1]
    out_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(png_path) or '.'
    base = os.path.splitext(os.path.basename(png_path))[0]
    pdf_path = os.path.join(out_dir, base + '.pdf')
    eps_path = os.path.join(out_dir, base + '.eps')

    png_to_pdf(png_path, pdf_path)
    print('wrote', pdf_path)
    subprocess.run(['gs', '-dNOPAUSE', '-dBATCH', '-dQUIET',
                    '-sDEVICE=eps2write', f'-sOutputFile={eps_path}', pdf_path],
                   check=True)
    print('wrote', eps_path)


if __name__ == '__main__':
    main()
