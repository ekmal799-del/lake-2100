"""Undergrowth layers (see pack-foliage.py): fern fronds, grass blades, grass clumps, shrub sprays,
broad herb leaves, reeds, and forest litter."""
from __future__ import annotations

import math
import random
from pathlib import Path

from foliage_canvas import Canvas, Piece, along, cut, stem_points
from foliage_layers import CELL, acg, leafy_spray, ph

SIZE = CELL * 2
HEART_BOXES = ((1320, 120, 1864, 960), (224, 80, 704, 1000), (256, 1080, 728, 1968), (1376, 1120, 1848, 1960))


def place(out: Canvas, c: Canvas, x: int, y: int) -> None:
    s = (slice(y, y + c.h), slice(x, x + c.w))
    out.rgb[s], out.a[s], out.height[s], out.thick[s] = c.rgb, c.a, c.height, c.thick


def fern_layer(src: Path) -> Canvas:
    """Two lanceolate twice-pinnate wood-fern fronds, one per half; scanned small fronds act as pinnae."""
    atlas = ph(src, "fern_02", "Diffuse", "Alpha")
    g = dict(gain=(0.92, 0.98, 0.84), sat=0.8)
    pinnae = [cut(atlas, b, **g) for b in ((1048, 1040, 1384, 1984), (1040, 48, 1408, 1032), (576, 48, 1000, 1568))]
    out = Canvas(SIZE, SIZE)
    for half in range(2):
        rng = random.Random(71 + half)
        c = Canvas(CELL, SIZE)
        rachis = stem_points(CELL * 0.5, SIZE * 0.99, SIZE * 0.95, 0.0, rng.uniform(-0.10, 0.10), 30)
        n = 25 + half * 3
        for i in range(n):
            t = 0.14 + 0.84 * i / n
            env = math.sin(math.pi * min(1.0, (0.10 + 0.95 * (t - 0.12)) ** 0.62)) if half == 0 else (1 - t) ** 0.8 * 1.12
            for side in (-1, 1):
                x, y, head = along(rachis, t + side * 0.006)
                length = max(26.0, CELL * 0.45 * env * rng.uniform(0.92, 1.05))
                c.paste(rng.choice(pinnae), x, y, length, head + side * math.radians(80 - 32 * t + rng.uniform(-4, 4)),
                        shade=rng.uniform(0.8, 1.05), z=0.3 + rng.uniform(0, 0.3), flip=rng.random() < 0.5, width_scale=1.05)
        c.stroke(rachis, 13, 4, (0.42, 0.40, 0.22), shade=0.8, z=0.9)
        place(out, c, half * CELL, 0)
    return out


def blades(src: Path) -> tuple[list[Piece], list[Piece], list[Piece]]:
    green_atlas = acg(src, "Foliage001")
    dry_atlas = ph(src, "grass_medium_02", "Diffuse", "Alpha")
    g = dict(gain=(0.94, 0.96, 0.86), sat=0.78)
    green = [cut(green_atlas, b, rotate=r, **g) for b, r in (
        ((304, 112, 376, 1864), 0), ((1104, 224, 1184, 1872), 0), ((688, 184, 776, 1856), 0), ((1488, 216, 1600, 1864), 0))]
    dry = [cut(dry_atlas, b, gain=(0.70, 0.73, 0.68), sat=0.8) for b in (
        (1752, 40, 2008, 2048), (1368, 344, 1704, 1832), (728, 472, 840, 1496), (920, 112, 1264, 1568))]
    heads_a, heads_b = acg(src, "Foliage002"), acg(src, "Foliage003")
    h = dict(gain=(0.88, 0.86, 0.80), sat=0.85)
    heads = [cut(heads_a, (1200, 240, 1480, 1936), rotate=8, **h), cut(heads_a, (168, 288, 432, 1992), rotate=8, **h),
             cut(heads_b, (1056, 320, 1536, 1640), rotate=14, **h)]
    return green, dry, heads


def blade_layer(src: Path) -> Canvas:
    """Eight 128 px columns: four fresh blades, two sun-cured blades, two flowering culms."""
    green, dry, heads = blades(src)
    out = Canvas(SIZE, SIZE)
    col = SIZE // 8
    for i, p in enumerate([*green, dry[2], dry[0], heads[0], heads[2]]):
        c = Canvas(col, SIZE)
        length = SIZE * 0.96
        c.paste(p, col / 2, SIZE * 0.985, length, 0.0, z=0.5, width_scale=min(4.0, 0.80 * col / (length * p.aspect)))
        place(out, c, i * col, 0)
    return out


def arched_leaf(c: Canvas, x: float, y: float, length: float, angle: float, bend: float, width: float, color, shade: float, z: float) -> None:
    """A single drooping grass leaf: narrow at its base, widest at a third, drawn out to a fine tip."""
    pts = stem_points(x, y, length, angle, bend, 18)
    c.stroke(pts[:7], width * 0.45, width, color, shade=shade, z=z, thickness=1.0)
    c.stroke(pts[6:], width, 1.0, color, shade=shade, z=z, thickness=1.0)


GREENS = ((0.33, 0.41, 0.20), (0.38, 0.45, 0.22), (0.30, 0.39, 0.22), (0.42, 0.46, 0.25))
STRAW = ((0.52, 0.47, 0.33), (0.47, 0.43, 0.31))


def clump(rng: random.Random, picks, count: int, height: float, lean: float, width: float, straw: float, heads=()) -> Canvas:
    """Scanned blades a few millimetres wide standing among arching leaves, light tips over a dark foot."""
    c = Canvas(CELL, CELL)
    for i in range(count):
        depth = i / count
        u = max(-0.8, min(0.8, rng.gauss(0, 0.32)))
        x, tall = CELL * (0.5 + width * u), CELL * height * rng.uniform(0.4, 1.0) * (1 - 0.35 * abs(u))
        shade, a = 0.42 + 0.62 * depth, u * lean + rng.uniform(-0.2, 0.2)
        if heads and rng.random() < 0.05:
            c.paste(rng.choice(heads), x, CELL * 0.99, CELL * height * rng.uniform(0.85, 1.02), a * 0.6, shade=shade * 0.85, z=depth, flip=rng.random() < 0.5)
        elif rng.random() < 0.45:
            c.paste(rng.choice(picks), x, CELL * 0.99, tall, a, shade=shade, z=depth, flip=rng.random() < 0.5, width_scale=rng.uniform(0.3, 0.62))
        else:
            color = rng.choice(STRAW if rng.random() < straw else GREENS)
            bend = (1 if a > 0 else -1) * rng.uniform(0.2, 1.3) * (0.5 + lean * 0.6)
            arched_leaf(c, x, CELL * 0.99, tall * 1.08, a, bend, rng.uniform(5, 10), color, shade * rng.uniform(0.85, 1.1), depth)
    return c


def clump_layer(src: Path) -> Canvas:
    """Mid-distance grass clumps: meadow, arching sedge, flowering, short turf."""
    green, _, heads = blades(src)
    rng = random.Random(83)
    cells = [
        clump(rng, green, 260, 0.95, 0.55, 0.40, 0.10),
        clump(rng, green, 230, 0.90, 1.05, 0.24, 0.06),
        clump(rng, green, 240, 0.93, 0.45, 0.42, 0.18, heads),
        clump(rng, green, 330, 0.62, 0.7, 0.46, 0.12),
    ]
    out = Canvas(SIZE, SIZE)
    for i, c in enumerate(cells):
        place(out, c, (i % 2) * CELL, (i // 2) * CELL)
    return out


def shrub_layer(src: Path) -> Canvas:
    """Bilberry, grey willow, nettle-like herb and honeysuckle sprays."""
    sorrel = ph(src, "shrub_04", "Diffuse", "Alpha")
    vinca = ph(src, "periwinkle_plant", "Diffuse", "opacity")
    nettle = ph(src, "nettle_plant", "Diffuse", "Alpha")
    elm = acg(src, "LeafSet001")
    small = dict(gain=(0.86, 0.92, 0.80), sat=0.75)
    bil = [cut(vinca, b, **small) for b in ((1168, 544, 1552, 744), (1200, 136, 1544, 296))]
    bil = [Piece(p.rgba.rotate(90, expand=True)) for p in bil]
    wil = [cut(sorrel, b, gain=(0.95, 0.98, 0.95), sat=0.7) for b in ((480, 1312, 672, 1880), (1240, 792, 1424, 1192), (1120, 1400, 1304, 1808))]
    net = [cut(nettle, b, gain=(0.85, 0.92, 0.82), sat=0.75) for b in ((568, 856, 888, 1264), (780, 1230, 1190, 1700))]
    hon = [cut(elm, b, gain=(0.86, 0.93, 0.80), sat=0.72) for b in ((816, 1128, 1184, 1944), (144, 1144, 488, 1896))]
    rng = random.Random(89)
    cells = [
        leafy_spray(rng, bil, (0.36, 0.33, 0.18), leaf_px=74, side_shoots=13, per_shoot=14, petiole=0.08),
        leafy_spray(rng, wil, (0.38, 0.33, 0.22), leaf_px=142, side_shoots=8, per_shoot=11, petiole=0.1),
        leafy_spray(rng, net, (0.34, 0.38, 0.22), leaf_px=176, side_shoots=6, per_shoot=7, petiole=0.15),
        leafy_spray(rng, hon, (0.36, 0.28, 0.20), leaf_px=128, side_shoots=9, per_shoot=9, petiole=0.12),
    ]
    out = Canvas(SIZE, SIZE)
    for i, c in enumerate(cells):
        place(out, c, (i % 2) * CELL, (i // 2) * CELL)
    return out


def herb_layer(src: Path) -> Canvas:
    """Large single leaves in 4x2 cells: four heart-shaped, two lobed, two ribbed."""
    g = dict(gain=(0.84, 0.92, 0.82), sat=0.75)
    heart, lobed, ribbed = acg(src, "LeafSet004"), acg(src, "LeafSet026"), acg(src, "LeafSet018")
    pieces = [
        *[cut(heart, b, **g) for b in HEART_BOXES],
        cut(lobed, (704, 208, 1344, 728), rotate=-90, **g), cut(lobed, (720, 1288, 1336, 1848), rotate=-90, **g),
        cut(ribbed, (72, 48, 624, 1944), gain=(0.66, 0.74, 0.70), sat=0.7),
        cut(ribbed, (752, 120, 1256, 1904), gain=(0.62, 0.72, 0.68), sat=0.7),
    ]
    out = Canvas(SIZE, SIZE)
    w, h = SIZE // 4, CELL
    for i, p in enumerate(pieces):
        c = Canvas(w, h)
        length = min(h * 0.95, w * 0.94 / p.aspect)
        c.paste(p, w / 2, h * 0.985, length, 0.0, z=0.4)
        place(out, c, (i % 4) * w, (i // 4) * h)
    return out


def reed_layer(src: Path) -> Canvas:
    """Four 256 px columns, 2.4 m tall: leafy reed, taller flowering reed, last year's straw, young shoot."""
    _, _, heads = blades(src)
    out = Canvas(SIZE, SIZE)
    col = SIZE // 4
    for i in range(4):
        rng = random.Random(97 + i)
        c = Canvas(col, SIZE)
        straw = i == 2
        height = (0.86, 0.80, 0.90, 0.66)[i]
        stem = stem_points(col / 2, SIZE * 0.995, SIZE * height, rng.uniform(-0.02, 0.02), rng.uniform(-0.05, 0.05), 24)
        color = (0.56, 0.49, 0.36) if straw else (0.40, 0.46, 0.26)
        c.stroke(stem, 11, 5, color, shade=0.95, z=0.3)
        leaves = (12, 10, 5, 10)[i]
        for k in range(leaves):
            t = 0.2 + 0.74 * (k + rng.uniform(-0.3, 0.3)) / leaves
            side = 1 if rng.random() < (0.8 if k % 2 else 0.2) else -1
            x, y, head = along(stem, t)
            arched_leaf(c, x, y, SIZE * rng.uniform(0.11, 0.2), head + side * rng.uniform(0.25, 0.75), side * rng.uniform(0.5, 1.7),
                        rng.uniform(9, 15), rng.choice(STRAW if straw or rng.random() < 0.08 else GREENS), rng.uniform(0.75, 1.12), 0.5 + rng.uniform(0, 0.4))
        if i in (1, 2):
            x, y, head = along(stem, 0.97)
            for k in range(4):
                c.paste(heads[k % 2], x, y + 24, SIZE * rng.uniform(0.10, 0.15), head + rng.uniform(-0.10, 0.20),
                        shade=0.8, z=1.0, tint=(0.60, 0.70, 0.86), width_scale=0.95)
        place(out, c, i * col, 0)
    return out


def litter_layer(src: Path) -> Canvas:
    """2x2 ground scatter: brown needles, leaf litter, fallen twigs, and a moss cushion."""
    needles = acg(src, "PineNeedles001")
    twig = ph(src, "searsia_lucida", "Diffuse", "Alpha")
    moss = ph(src, "moss_01", "Diffuse", "Alpha")
    oldleaf = acg(src, "LeafSet001")
    alder = acg(src, "LeafSet024")
    ned = [cut(needles, b, rotate=90, gain=(0.72, 0.66, 0.62), sat=0.7) for b in ((48, 488, 1120, 840), (48, 1680, 1008, 1848), (1192, 728, 1968, 880))]
    twigs = [cut(twig, (552, 1000, 960, 2048), gain=(0.7, 0.68, 0.66), sat=0.6), cut(twig, (976, 1352, 1192, 2048), gain=(0.7, 0.68, 0.66), sat=0.6)]
    brown = dict(gain=(0.62, 0.53, 0.44), sat=0.30)
    dead = [cut(oldleaf, (816, 1128, 1184, 1944), **brown), cut(alder, (776, 1376, 1264, 2032), **brown), cut(alder, (88, 8, 600, 672), **brown)]
    sprig = [cut(moss, b, gain=(0.80, 0.92, 0.70), sat=0.85) for b in ((1370, 560, 1720, 1010), (860, 1380, 1190, 1860), (1560, 1370, 1880, 1850))]
    rng = random.Random(101)

    def scatter(jobs) -> Canvas:
        c = Canvas(CELL, CELL)
        for pieces, count, lo, hi, shade in jobs:
            for _ in range(count):
                r, a = CELL * 0.36 * math.sqrt(rng.random()), rng.uniform(0, 2 * math.pi)
                c.paste(rng.choice(pieces), CELL / 2 + math.cos(a) * r, CELL / 2 + math.sin(a) * r, CELL * rng.uniform(lo, hi),
                        rng.uniform(0, 2 * math.pi), shade=shade * rng.uniform(0.7, 1.15), z=rng.random(), flip=rng.random() < 0.5)
        return c

    def cushion() -> Canvas:
        c = Canvas(CELL, CELL)
        for i in range(120):
            d = i / 120
            u = rng.gauss(0, 0.28)
            c.paste(rng.choice(sprig), CELL * (0.5 + 0.42 * max(-0.95, min(0.95, u * 1.4))), CELL * (0.99 - 0.02 * d),
                    CELL * rng.uniform(0.34, 0.62) * math.sqrt(max(0.15, 1 - u * u * 2.2)), u * 0.9 + rng.uniform(-0.25, 0.25),
                    shade=0.55 + 0.5 * d, z=d, flip=rng.random() < 0.5)
        return c

    cells = [
        scatter([(ned, 85, 0.14, 0.24, 0.8), (twigs, 7, 0.32, 0.6, 0.7)]),
        scatter([(ned, 26, 0.12, 0.2, 0.7), (dead, 60, 0.05, 0.095, 0.8), (twigs, 3, 0.25, 0.4, 0.7)]),
        scatter([(dead, 34, 0.045, 0.085, 0.7), (twigs, 16, 0.25, 0.55, 0.75), (ned, 20, 0.12, 0.2, 0.7)]),
        cushion(),
    ]
    out = Canvas(SIZE, SIZE)
    for i, c in enumerate(cells):
        place(out, c, (i % 2) * CELL, (i // 2) * CELL)
    return out
