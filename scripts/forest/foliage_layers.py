"""Tree foliage and bark layers (see pack-foliage.py). Every foliage layer holds 2x2 spray cells:
three different sprays of ~0.7 m and, bottom right, one dense bough of ~1.6 m for distant levels of detail."""
from __future__ import annotations

import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from foliage_canvas import Canvas, Piece, along, cut, load_atlas, stem_points, srgb_to_linear, tune

CELL = 1024  # supersampled cell size (512 px in the packed layer)
UP = 0.0


def ph(src: Path, asset: str, color: str, alpha: str) -> Image.Image:
    return load_atlas(src / "polyhaven" / f"{asset}__{color}.png", src / "polyhaven" / f"{asset}__{alpha}.png")


def acg(src: Path, asset: str) -> Image.Image:
    d = src / "ambientcg" / asset
    return load_atlas(d / f"{asset}_2K-JPG_Color.jpg", d / f"{asset}_2K-JPG_Opacity.jpg")


def blank_atlas(w: int, h: int) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    return img, ImageDraw.Draw(img)


def assemble(cells: list[Canvas]) -> Canvas:
    out = Canvas(CELL * 2, CELL * 2)
    for i, c in enumerate(cells):
        y, x = (i // 2) * CELL, (i % 2) * CELL
        s = (slice(y, y + CELL), slice(x, x + CELL))
        out.rgb[s], out.a[s], out.height[s], out.thick[s] = c.rgb, c.a, c.height, c.thick
    return out


# --- Conifers ---------------------------------------------------------------------------------


def conifer_spray(rng: random.Random, twigs: list[Piece], tips: list[Piece], stem_color, *, scale=1.0,
                  spread=0.92, count=13, bend=0.12) -> Canvas:
    """Flat branchlet: opposite side twigs shortening towards the tip, as on spruce and fir."""
    c = Canvas(CELL, CELL)
    main = stem_points(CELL * 0.5, CELL * 0.985, CELL * 0.80, rng.uniform(-0.05, 0.05), rng.uniform(-bend, bend))
    for i in range(count):
        t = 0.03 + 0.9 * i / count
        for side in (-1, 1):
            if rng.random() < 0.06:
                continue
            tt = min(0.97, t + rng.uniform(-0.02, 0.03))
            x, y, head = along(main, tt)
            env = min(1.0, 0.5 + 3.2 * tt) * (1 - tt) ** 0.62 + 0.10
            length = CELL * 0.46 * spread * env * rng.uniform(0.82, 1.08) * scale
            ang = head + side * (math.radians(58 - 22 * tt) + rng.uniform(-0.12, 0.12))
            c.paste(rng.choice(twigs), x, y, length, ang, shade=rng.uniform(0.72, 1.02) * (0.78 + 0.24 * tt),
                    z=rng.uniform(0, 0.5), flip=rng.random() < 0.5, width_scale=0.86)
    c.stroke(main, 9 * scale, 4 * scale, stem_color, shade=0.8, z=0.9)
    for i in range(count):
        t = 0.05 + 0.88 * i / count
        x, y, head = along(main, t)
        c.paste(rng.choice(tips), x, y, CELL * rng.uniform(0.11, 0.18) * scale,
                head + rng.uniform(-0.9, 0.9), shade=rng.uniform(0.85, 1.1), z=1.0, flip=rng.random() < 0.5)
    x, y, head = along(main, 0.95)
    c.paste(rng.choice(twigs), x, y, CELL * 0.15 * scale, head, shade=1.08, z=1.1)
    return c


def conifer_bough(rng: random.Random, sprays: list[Canvas], stem_color, droop=0.0) -> Canvas:
    """Dense 1.6 m bough assembled from the finished sprays; used by distant levels of detail."""
    pieces = [canvas_piece(s) for s in sprays]
    c = Canvas(CELL, CELL)
    main = stem_points(CELL * 0.5, CELL * 0.985, CELL * 0.7, 0.0, 0.05)
    c.stroke(main, 14, 5, stem_color, shade=0.55, z=0.1)
    for i in range(10):
        t = 0.02 + 0.9 * i / 10
        for side in (-1, 1):
            x, y, head = along(main, t)
            env = min(1.0, 0.6 + 2.0 * t) * (1 - t) ** 0.5 + 0.12
            c.paste(rng.choice(pieces), x, y, CELL * 0.47 * env * rng.uniform(0.85, 1.1),
                    head + side * (math.radians(60 - 26 * t + droop * 20) + rng.uniform(-0.15, 0.15)),
                    shade=rng.uniform(0.62, 1.0), z=0.2 + 0.08 * i, flip=rng.random() < 0.5)
    x, y, head = along(main, 0.82)
    c.paste(rng.choice(pieces), x, y, CELL * 0.3, head, shade=1.05, z=1.2)
    return c


def canvas_piece(c: Canvas) -> Piece:
    from foliage_canvas import linear_to_srgb

    rgb = linear_to_srgb(c.rgb / np.maximum(c.a[..., None], 1e-4))
    arr = (np.dstack([rgb, c.a]) * 255 + 0.5).astype(np.uint8)
    # Keep the full height below the stem base so that the base stays at the bottom centre
    return Piece(Image.fromarray(arr, "RGBA").crop((0, 0, CELL, int(CELL * 0.985))))


def spruce_layer(src: Path) -> Canvas:
    atlas = ph(src, "fir_tree_01", "twig_diff", "twig_alpha")
    cool = dict(gain=(0.92, 0.98, 0.98), sat=0.78)
    twigs = [cut(atlas, b, **cool) for b in ((624, 816, 1320, 1592), (1296, 920, 1968, 1700),
                                             (1336, 80, 1928, 760), (384, 88, 880, 640))]
    tips = [cut(atlas, (1096, 200, 1208, 472), **cool), cut(atlas, (1008, 528, 1296, 824), **cool)]
    rng = random.Random(11)
    stem = (0.30, 0.24, 0.17)
    sprays = [conifer_spray(rng, twigs, tips, stem, spread=s, count=n) for s, n in ((0.98, 12), (0.86, 13), (0.78, 11))]
    return assemble([*sprays, conifer_bough(rng, sprays, stem)])


def needle_tuft(rng: random.Random, n: int, length: float, color, spread=math.pi) -> Piece:
    """Rosette of soft larch needles seen obliquely, base at the bottom centre."""
    s = int(length * 2.2)
    img, d = blank_atlas(s, s)
    cx, cy = s / 2, s * 0.62
    for i in range(n):
        a = (i / n - 0.5) * 2 * spread + rng.uniform(-0.25, 0.25)
        fore = rng.uniform(0.45, 1.0) * (0.72 + 0.28 * math.cos(a))
        l = length * fore
        k = rng.uniform(0.78, 1.18)
        col = tuple(int(255 * min(1, v * k)) for v in color) + (255,)
        ex, ey = cx + math.sin(a) * l, cy - math.cos(a) * l * 0.86
        mx, my = cx + math.sin(a) * l * 0.5, cy - math.cos(a) * l * 0.5 - l * 0.06
        d.line([(cx, cy), (mx, my), (ex, ey)], fill=col, width=5)
    return Piece(img)


def larch_layer(_src: Path) -> Canvas:
    rng = random.Random(23)
    greens = ((0.42, 0.52, 0.30), (0.38, 0.48, 0.28), (0.46, 0.55, 0.33))
    tufts = [needle_tuft(rng, rng.randint(24, 34), 46, rng.choice(greens), spread=rng.uniform(1.7, 2.9)) for _ in range(16)]
    stem = (0.50, 0.42, 0.30)

    def shoot(c: Canvas, pts, step: float, shade: float) -> None:
        total = sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
        n = max(2, int(total / step))
        for k in range(n):
            x, y, head = along(pts, (k + 0.6) / n)
            side = 1 if k % 2 else -1
            c.paste(rng.choice(tufts), x, y + 18, rng.uniform(78, 104), head + side * rng.uniform(0.3, 1.0),
                    shade=shade * rng.uniform(0.82, 1.15), z=rng.uniform(0.2, 1.0), thickness=0.6)

    sprays = []
    for density in (8, 7, 6):
        c = Canvas(CELL, CELL)
        main = stem_points(CELL * 0.5, CELL * 0.985, CELL * 0.88, rng.uniform(-0.06, 0.06), rng.uniform(-0.2, 0.2))
        sides = []
        for i in range(density):
            t = 0.06 + 0.8 * i / density
            for side in (-1, 1):
                if rng.random() < 0.12:
                    continue
                x, y, head = along(main, t + rng.uniform(0, 0.04))
                sides.append(stem_points(x, y, CELL * (0.46 - 0.3 * t) * rng.uniform(0.75, 1.1),
                                         head + side * math.radians(rng.uniform(42, 66)), -side * 0.4))
        for s in sides:
            c.stroke(s, 5, 3, stem, shade=0.8, z=0.1)
            shoot(c, s, 25, 0.92)
        c.stroke(main, 9, 4, stem, shade=0.9, z=0.5)
        shoot(c, main, 24, 1.05)
        sprays.append(c)
    return assemble([*sprays, conifer_bough(rng, sprays, stem, droop=0.4)])


def pine_layer(src: Path) -> Canvas:
    atlas = ph(src, "pine_tree_01", "twig_diff", "twig_alpha")
    green = dict(gain=(0.80, 0.98, 0.86), sat=0.85)
    brush = [cut(atlas, (78, 80, 484, 880), **green), cut(atlas, (1366, 690, 1925, 1066), rotate=90, **green)]
    rng = random.Random(37)
    stem = (0.42, 0.34, 0.25)
    sprays = []
    for n in (9, 8, 7):
        c = Canvas(CELL, CELL)
        main = stem_points(CELL * 0.5, CELL * 0.985, CELL * 0.72, rng.uniform(-0.06, 0.06), rng.uniform(-0.25, 0.25))
        for i in range(n):
            t = 0.2 + 0.72 * i / n
            side = 1 if i % 2 else -1
            x, y, head = along(main, t)
            s = stem_points(x, y, CELL * (0.30 - 0.18 * t), head + side * math.radians(rng.uniform(40, 62)), -side * 0.5)
            c.stroke(s, 8, 5, stem, shade=0.75, z=0.1)
            ex, ey, eh = along(s, 0.55)
            for _ in range(3):
                c.paste(rng.choice(brush), ex, ey, CELL * rng.uniform(0.25, 0.32), eh + rng.uniform(-0.5, 0.5),
                        shade=rng.uniform(0.7, 1.08), z=rng.uniform(0.2, 1.0), flip=rng.random() < 0.5, width_scale=1.25)
        c.stroke(main, 12, 7, stem, shade=0.85, z=0.5)
        for t in (0.62, 0.74, 0.86):
            x, y, head = along(main, t)
            for k in range(3):
                c.paste(rng.choice(brush), x, y, CELL * rng.uniform(0.26, 0.31), head + (k - 1) * 0.55 + rng.uniform(-0.1, 0.1),
                        shade=rng.uniform(0.85, 1.12), z=1.0, flip=rng.random() < 0.5, width_scale=1.25)
        sprays.append(c)
    return assemble([*sprays, conifer_bough(rng, sprays, stem)])


# --- Broadleaves ------------------------------------------------------------------------------


def leafy_spray(rng: random.Random, leaves: list[Piece], stem_color, *, leaf_px: float, side_shoots: int,
                per_shoot: int, droop=0.0, petiole=0.35, width_scale=1.0, bough=False) -> Canvas:
    """Twig with alternate leaves on petioles; outer leaves overlap and shade the inner ones."""
    c = Canvas(CELL, CELL)
    main = stem_points(CELL * 0.5, CELL * 0.985, CELL * (0.74 if bough else 0.8), rng.uniform(-0.08, 0.08), rng.uniform(-0.25, 0.25))
    shoots = [(main, 1.0)]
    for i in range(side_shoots):
        t = 0.08 + 0.78 * i / max(1, side_shoots)
        side = 1 if i % 2 else -1
        x, y, head = along(main, t)
        length = CELL * (0.50 - 0.28 * t) * rng.uniform(0.8, 1.1)
        shoots.append((stem_points(x, y, length, head + side * math.radians(rng.uniform(38, 62)), -side * (0.45 - droop)), 0.9))
    for pts, _ in reversed(shoots):
        c.stroke(pts, 9 if pts is main else 5, 4 if pts is main else 2.5, stem_color, shade=0.8, z=0.1)
    jobs = []
    for pts, bright in shoots:
        n = per_shoot + (3 if pts is main else 0)
        for k in range(n):
            t = 0.16 + 0.84 * (k + rng.uniform(0.1, 0.9)) / n
            side = 1 if k % 2 else -1
            jobs.append((rng.random(), pts, t, side, bright))
    jobs.sort()
    for depth, pts, t, side, bright in jobs:
        x, y, head = along(pts, t)
        a = head + side * math.radians(rng.uniform(25, 78)) + droop * rng.uniform(-0.6, 0.6)
        size = leaf_px * rng.uniform(0.68, 1.12)
        px, py = x + math.sin(a) * size * petiole, y - math.cos(a) * size * petiole
        c.stroke([(x, y), (px, py)], 3, 2, stem_color, shade=0.9, z=depth)
        warm = rng.random()
        tint = (1.0 + 0.10 * warm, 1.0, 1.0 - 0.08 * warm)
        c.paste(rng.choice(leaves), px, py, size, a + rng.uniform(-0.25, 0.25), shade=bright * (0.62 + 0.46 * depth),
                z=depth, flip=rng.random() < 0.5, width_scale=width_scale * rng.uniform(0.72, 1.06), tint=tint)
    return c


def broadleaf_layer(leaves: list[Piece], seed: int, stem, leaf_px: float, density: int, **kw) -> Canvas:
    rng = random.Random(seed)
    sprays = [leafy_spray(rng, leaves, stem, leaf_px=leaf_px, side_shoots=s, per_shoot=p, **kw)
              for s, p in ((10, density), (9, density), (8, density - 1))]
    bough = leafy_spray(rng, leaves, stem, leaf_px=leaf_px * 0.6, side_shoots=18, per_shoot=density * 3, bough=True, **kw)
    return assemble([*sprays, bough])


def birch_layer(src: Path) -> Canvas:
    a = acg(src, "LeafSet001")
    b = acg(src, "LeafSet014")
    g = dict(gain=(0.84, 0.92, 0.80), sat=0.74)
    leaves = [cut(a, x, **g) for x in ((816, 1128, 1184, 1944), (144, 1144, 488, 1896))]
    leaves += [cut(b, x, **g) for x in ((824, 1080, 1304, 1976), (1480, 1088, 1912, 1976))]
    return broadleaf_layer(leaves, 41, (0.33, 0.24, 0.17), 104, 11, droop=0.35, petiole=0.42, width_scale=1.22)


def alder_layer(src: Path) -> Canvas:
    a = acg(src, "LeafSet024")
    boxes = ((1464, 688, 1936, 1360), (88, 8, 600, 672), (776, 1376, 1264, 2032), (1472, 8, 1952, 664), (792, 720, 1264, 1360))
    leaves = [cut(a, x, gain=(0.84, 0.90, 0.80), sat=0.72) for x in boxes]
    return broadleaf_layer(leaves, 43, (0.28, 0.24, 0.18), 118, 9, droop=0.1, petiole=0.24, width_scale=1.1)


def maple_layer(src: Path) -> Canvas:
    a = acg(src, "LeafSet010")
    boxes = ((136, 88, 960, 944), (144, 1016, 912, 2016), (1160, 80, 1856, 936), (1224, 1008, 1856, 1992))
    leaves = [cut(a, x, gain=(0.72, 0.78, 0.76), sat=0.58) for x in boxes]
    return broadleaf_layer(leaves, 47, (0.40, 0.25, 0.18), 156, 8, droop=0.1, petiole=0.3)


# --- Bark (tiling) ------------------------------------------------------------------------------


def make_tileable(img: np.ndarray, blend=0.12) -> np.ndarray:
    """Cross-fades opposite borders so that the crop repeats without a seam."""
    out = img
    for axis in (0, 1):
        n = out.shape[axis]
        k = int(n * blend)
        body = np.take(out, range(k, n), axis=axis)
        head = np.take(out, range(0, k), axis=axis)
        w = np.linspace(0, 1, k, dtype=np.float32)
        w = w.reshape([-1 if i == axis else 1 for i in range(out.ndim)])
        tail = np.take(body, range(body.shape[axis] - k, body.shape[axis]), axis=axis)
        body = body.copy()
        idx = [slice(None)] * out.ndim
        idx[axis] = slice(body.shape[axis] - k, body.shape[axis])
        body[tuple(idx)] = tail * (1 - w) + head * w
        out = body
    return out


def flatten(rgb: np.ndarray, strength=0.75) -> np.ndarray:
    """Removes baked large-scale lighting so that repeated bark does not band."""
    h, w, _ = rgb.shape
    small = Image.fromarray((rgb * 255).astype(np.uint8)).resize((6, 6), Image.Resampling.BOX)
    low = np.asarray(small.resize((w, h), Image.Resampling.BICUBIC), np.float32) / 255.0
    return np.clip(rgb * (1 + strength * (rgb.mean(axis=(0, 1)) / np.maximum(low, 0.03) - 1)), 0, 1)


def bark(src: Path, color: str, normal: str, rough: str, size: int, **t) -> dict[str, np.ndarray]:
    def load(p, mode):
        return np.asarray(Image.open(src / p).convert(mode).resize((size * 5 // 4, size * 5 // 4), Image.Resampling.LANCZOS), np.float32) / 255.0

    def tile(x):
        x = make_tileable(x)
        img = [np.asarray(Image.fromarray(x[..., i]).resize((size, size), Image.Resampling.LANCZOS)) for i in range(x.shape[2])]
        return np.dstack(img)

    rgb = tile(tune(flatten(load(color, "RGB")), **t))
    n = tile(load(normal, "RGB")) * 2 - 1
    r = tile(load(rough, "L")[..., None])[..., 0]
    return {"rgb": np.clip(srgb_to_linear(np.clip(rgb, 0, 1)), 0, 1), "normal": n / np.linalg.norm(n, axis=2, keepdims=True), "rough": r}


def birch_bark(src: Path, size: int) -> dict[str, np.ndarray]:
    """Cherry bark carries the right horizontal lenticels; bleach it and add the black diamond scars."""
    b = bark(src, "polyhaven/sakura_bark__Diffuse.jpg", "polyhaven/sakura_bark__nor_gl.jpg", "polyhaven/sakura_bark__Rough.jpg", size, sat=0.18)
    luma = b["rgb"].mean(axis=2)
    lo, hi = np.percentile(luma, (3, 90))
    v = np.clip((luma - lo) / (hi - lo), 0, 1.15) ** 0.75
    white = np.array([0.52, 0.50, 0.46], np.float32)
    dark = np.array([0.075, 0.065, 0.058], np.float32)
    rgb = dark + (white - dark) * v[..., None]
    rng = random.Random(5)
    mask = Image.new("L", (size * 3, size * 3), 0)
    d = ImageDraw.Draw(mask)
    for _ in range(15):
        x, y = rng.uniform(0, size), rng.uniform(0, size)
        w, h = size * rng.uniform(0.03, 0.10), size * rng.uniform(0.012, 0.035)
        pts = []
        for k in range(18):
            a = 2 * math.pi * k / 18
            r = rng.uniform(0.7, 1.15) / (abs(math.cos(a)) + abs(math.sin(a))) ** 0.6
            pts.append((x + math.cos(a) * w * r, y + math.sin(a) * h * r))
        for ox in range(3):
            for oy in range(3):
                d.polygon([(px + ox * size, py + oy * size) for px, py in pts], fill=255)
    m = np.asarray(mask.crop((size, size, size * 2, size * 2)).resize((size, size)), np.float32)[..., None] / 255.0
    b["rgb"] = rgb * (1 - m * 0.88)
    b["rough"] = np.clip(0.62 + m[..., 0] * 0.25, 0, 1)
    return b


def end_grain(size: int) -> dict[str, np.ndarray]:
    """Weathered cross-section with annual rings and radial cracks for stumps and cut logs."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size - 0.5
    rng = np.random.default_rng(9)
    ang = np.arctan2(yy, xx)
    wob = sum(rng.uniform(0.004, 0.012) * np.sin(ang * k + rng.uniform(0, 6.28)) for k in range(2, 8))
    r = np.hypot(xx * 1.04, yy) + wob
    rings = 0.5 + 0.5 * np.sin((np.maximum(r, 0) * 2) ** 0.85 * 150 + 2.2 * np.sin(r * 31))
    cracks = np.zeros_like(r)
    for _ in range(9):
        a, r0 = rng.uniform(-math.pi, math.pi), rng.uniform(0.02, 0.2)
        da = np.abs(np.angle(np.exp(1j * (ang - a - 0.05 * np.sin(r * 40)))))
        cracks = np.maximum(cracks, np.clip(1 - da * r * 240 / (1 + 6 * r), 0, 1) * (r > r0))
    noise = np.asarray(Image.fromarray((rng.random((96, 96)) * 255).astype(np.uint8)).resize((size, size), Image.Resampling.BICUBIC), np.float32) / 255
    v = (0.62 + 0.38 * rings) * (0.75 + 0.5 * noise) * (1 - 0.75 * cracks)
    rgb = np.array([0.20, 0.172, 0.135], np.float32) * v[..., None]
    n = np.dstack([np.zeros_like(r), np.zeros_like(r), np.ones_like(r)])
    return {"rgb": rgb.astype(np.float32), "normal": n, "rough": np.full_like(r, 0.9)}
