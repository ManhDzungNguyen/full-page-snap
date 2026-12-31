#!/usr/bin/env python3
"""Draws the extension icons. Run: python3 tools/make_icons.py

Drawn on a 48 grid in the panel's language: flat, square corners, even
strokes of 3 and one orange mark. Four viewfinder corners around a camera,
whose lens is the orange mark. Standard library only.
"""
import math
import os
import struct
import zlib

GRID = 48
SAMPLES = 4  # supersampling per axis for anti-aliasing
BACKGROUND = (0x26, 0x26, 0x24)  # panel (dark) so the icon reads on any toolbar
INK = (0xDE, 0xDC, 0xD1)  # text (dark)
ACCENT = (0xD9, 0x77, 0x57)

LENS_CENTRE = (24, 26)
LENS_RADIUS = 4.5


def in_rect(x, y, x1, y1, x2, y2):
    return x1 <= x <= x2 and y1 <= y <= y2


def in_bracket(x, y):
    # Four viewfinder corners: arms 10 long, stroke 3, 4 from the edge.
    # Mirroring the point into the top-left quadrant covers all four.
    mx = x if x <= GRID / 2 else GRID - x
    my = y if y <= GRID / 2 else GRID - y
    return in_rect(mx, my, 4, 4, 14, 7) or in_rect(mx, my, 4, 4, 7, 14)


def colour_at(x, y):
    # Lens: the only orange in the logo.
    if math.hypot(x - LENS_CENTRE[0], y - LENS_CENTRE[1]) <= LENS_RADIUS:
        return ACCENT
    if in_bracket(x, y):
        return INK
    # Camera body: outline from (12, 17) to (36, 35), stroke 3.
    if in_rect(x, y, 12, 17, 36, 35) and not in_rect(x, y, 15, 20, 33, 32):
        return INK
    # Viewfinder bump on top of the body.
    if in_rect(x, y, 19, 13, 29, 17):
        return INK
    return BACKGROUND


def render(size):
    rows = []
    step = GRID / (size * SAMPLES)
    for py in range(size):
        row = bytearray([0])  # PNG filter type: none
        for px in range(size):
            total = [0, 0, 0]
            for sy in range(SAMPLES):
                for sx in range(SAMPLES):
                    colour = colour_at((px * SAMPLES + sx + 0.5) * step, (py * SAMPLES + sy + 0.5) * step)
                    for c in range(3):
                        total[c] += colour[c]
            row.extend(round(value / SAMPLES**2) for value in total)
        rows.append(bytes(row))
    return b"".join(rows)


def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))


def write_png(path, size):
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)  # 8-bit RGB
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", header))
        f.write(chunk(b"IDAT", zlib.compress(render(size), 9)))
        f.write(chunk(b"IEND", b""))


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
    os.makedirs(out, exist_ok=True)
    for size in (16, 32, 48, 128):
        write_png(os.path.join(out, f"icon{size}.png"), size)
        print(f"icons/icon{size}.png")
