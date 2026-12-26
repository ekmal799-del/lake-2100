"""
Small compositing toolkit used by pack-foliage.py.

Scanned CC0 leaves, twigs and blades are cut out of their source atlases ("pieces") and layered into
larger plant parts ("sprays") on a supersampled canvas. The canvas tracks colour, coverage, a height
field (for the normal map) and optical thickness (for back-lit translucency).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


@dataclass
class Piece:
    """A cut-out with its stem base at the bottom centre, growing upwards. RGB in 0..1 sRGB."""

    rgba: Image.Image

    @property
    def aspect(self) -> float:
        return self.rgba.width / self.rgba.height


def tune(rgb: np.ndarray, gain=(1.0, 1.0, 1.0), sat=1.0, gamma=1.0) -> np.ndarray:
    luma = (rgb @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
    out = luma + (rgb - luma) * sat
    return np.clip(np.power(np.clip(out, 0, 1), gamma) * np.array(gain), 0, 1)


def load_atlas(color_path, alpha_path, size=2048) -> Image.Image:
    rgb = Image.open(color_path).convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    a = Image.open(alpha_path).convert("L").resize((size, size), Image.Resampling.LANCZOS)
    rgb.putalpha(a)
    return rgb


def find_components(atlas: Image.Image, grid=256, min_cells=12, threshold=60) -> list[tuple[int, int, int, int]]:
    """Bounding boxes (in atlas pixels) of connected alpha islands, largest first."""
    k = atlas.width // grid
    a = np.asarray(atlas.getchannel("A"), dtype=np.uint8).reshape(grid, k, grid, k).max(axis=(1, 3)) > threshold
    seen = np.zeros_like(a)
    boxes = []
    for sy, sx in zip(*np.nonzero(a)):
        if seen[sy, sx]:
            continue
        stack, cells = [(sy, sx)], []
        seen[sy, sx] = True
        while stack:
            y, x = stack.pop()
            cells.append((y, x))
            for ny in range(max(0, y - 1), min(grid, y + 2)):
                for nx in range(max(0, x - 1), min(grid, x + 2)):
                    if a[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
        if len(cells) >= min_cells:
            ys, xs = [c[0] for c in cells], [c[1] for c in cells]
            boxes.append((len(cells), (min(xs) * k, min(ys) * k, (max(xs) + 1) * k, (max(ys) + 1) * k)))
    boxes.sort(key=lambda b: -b[0])
    return [b for _, b in boxes]


def keep_largest(img: Image.Image, k=4, threshold=70) -> Image.Image:
    """Clears everything but the largest connected island, i.e. neighbours that reach into the crop."""
    w, h = (img.width // k) * k, (img.height // k) * k
    a = np.asarray(img.getchannel("A"), np.uint8)[:h, :w].reshape(h // k, k, w // k, k).max(axis=(1, 3)) > threshold
    label = np.zeros(a.shape, np.int32)
    best, best_n, cur = 0, 0, 0
    for sy, sx in zip(*np.nonzero(a)):
        if label[sy, sx]:
            continue
        cur += 1
        stack, n = [(sy, sx)], 0
        label[sy, sx] = cur
        while stack:
            y, x = stack.pop()
            n += 1
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < a.shape[0] and 0 <= nx < a.shape[1] and a[ny, nx] and not label[ny, nx]:
                    label[ny, nx] = cur
                    stack.append((ny, nx))
        if n > best_n:
            best, best_n = cur, n
    keep = np.kron(label == best, np.ones((k, k), bool))
    arr = np.asarray(img).copy()
    arr[h:, :, 3] = 0
    arr[:, w:, 3] = 0
    arr[:h, :w, 3] *= keep
    return Image.fromarray(arr, "RGBA")


def cut(atlas: Image.Image, box, rotate=0.0, **tune_args) -> Piece:
    """Crops a piece, rotates it so that it grows upwards and trims it to its alpha."""
    img = keep_largest(atlas.crop(box))
    if rotate:
        img = img.rotate(rotate, Image.Resampling.BICUBIC, expand=True)
    bbox = img.getchannel("A").point(lambda v: 255 if v > 40 else 0).getbbox()
    img = img.crop(bbox)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    rgb = tune(arr[..., :3], **tune_args)
    out = np.dstack([rgb, arr[..., 3]])
    return Piece(Image.fromarray((out * 255 + 0.5).astype(np.uint8), "RGBA"))


class Canvas:
    """Linear-light, premultiplied layering of pieces. Pixel origin top-left, y down."""

    def __init__(self, w: int, h: int):
        self.w, self.h = w, h
        self.rgb = np.zeros((h, w, 3), np.float32)
        self.a = np.zeros((h, w), np.float32)
        self.height = np.zeros((h, w), np.float32)
        self.thick = np.zeros((h, w), np.float32)

    def paste(self, piece: Piece, x: float, y: float, length: float, angle: float, shade=1.0, z=0.0,
              flip=False, width_scale=1.0, tint=(1.0, 1.0, 1.0), thickness=1.0) -> None:
        """Pastes a piece with its base at (x, y), `length` px long, rotated `angle` rad clockwise from up."""
        ph = max(2, int(round(length)))
        pw = max(2, int(round(length * piece.aspect * width_scale)))
        img = piece.rgba.resize((pw, ph), Image.Resampling.LANCZOS)
        if flip:
            img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        diag = int(math.ceil(math.hypot(pw, 2 * ph))) + 4
        pad = Image.new("RGBA", (diag, diag), (0, 0, 0, 0))
        pad.paste(img, ((diag - pw) // 2, diag // 2 - ph))
        rot = pad.rotate(-math.degrees(angle), Image.Resampling.BICUBIC)
        x0, y0 = int(round(x)) - diag // 2, int(round(y)) - diag // 2
        cx0, cy0 = max(0, x0), max(0, y0)
        cx1, cy1 = min(self.w, x0 + diag), min(self.h, y0 + diag)
        if cx1 <= cx0 or cy1 <= cy0:
            return
        arr = np.asarray(rot, dtype=np.float32)[cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0] / 255.0
        alpha = arr[..., 3]
        rgb = srgb_to_linear(arr[..., :3]) * shade * np.array(tint, np.float32)
        self._over(cy0, cy1, cx0, cx1, rgb, alpha, z, thickness)

    def _over(self, y0, y1, x0, x1, rgb, alpha, z, thickness) -> None:
        s = (slice(y0, y1), slice(x0, x1))
        k = alpha[..., None]
        self.rgb[s] = rgb * k + self.rgb[s] * (1 - k)
        self.a[s] = alpha + self.a[s] * (1 - alpha)
        luma = rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        self.height[s] = (z + luma * 0.6) * alpha + self.height[s] * (1 - alpha)
        self.thick[s] += alpha * thickness

    def stroke(self, pts, w0: float, w1: float, color, shade=1.0, z=0.0, thickness=3.0) -> None:
        """Tapered round stem through points; colour in sRGB 0..1."""
        # Drawn on a patch around the stem: a clump has hundreds of blades
        margin = int(max(w0, w1)) + 2
        ox = max(0, int(min(p[0] for p in pts)) - margin)
        oy = max(0, int(min(p[1] for p in pts)) - margin)
        pw = min(self.w, int(max(p[0] for p in pts)) + margin) - ox
        ph = min(self.h, int(max(p[1] for p in pts)) + margin) - oy
        if pw <= 0 or ph <= 0:
            return
        pts = [(px - ox, py - oy) for px, py in pts]
        img = Image.new("L", (pw, ph), 0)
        d = ImageDraw.Draw(img)
        n = len(pts)
        for i in range(n - 1):
            w = w0 + (w1 - w0) * (i / max(1, n - 2))
            d.line([tuple(pts[i]), tuple(pts[i + 1])], fill=255, width=max(1, int(round(w))))
            r = w * 0.5
            d.ellipse([pts[i][0] - r, pts[i][1] - r, pts[i][0] + r, pts[i][1] + r], fill=255)
        bbox = img.getbbox()
        if bbox is None:
            return
        x0, y0, x1, y1 = bbox
        alpha = np.asarray(img.crop(bbox), np.float32) / 255.0
        soft = np.asarray(img.crop(bbox).filter(ImageFilter.GaussianBlur(max(1.0, w0 * 0.3))), np.float32) / 255.0
        rgb = srgb_to_linear(np.array(color, np.float32)) * shade
        rgb = np.ones(alpha.shape + (3,), np.float32) * rgb * (0.55 + 0.6 * soft[..., None])
        self._over(oy + y0, oy + y1, ox + x0, ox + x1, rgb, alpha, z, thickness)

    def downsample(self, k: int) -> "Canvas":
        def box(x):
            return x.reshape(self.h // k, k, self.w // k, k, *x.shape[2:]).mean(axis=(1, 3))

        c = Canvas(self.w // k, self.h // k)
        c.rgb, c.a, c.height, c.thick = box(self.rgb), box(self.a), box(self.height), box(self.thick)
        return c


def stem_points(x, y, length, angle, bend, n=14):
    """Points along a gently curving stem; angle clockwise from up, bend is the total turn in radians."""
    pts, a, step = [(x, y)], angle, length / n
    for _ in range(n):
        x += math.sin(a) * step
        y -= math.cos(a) * step
        a += bend / n
        pts.append((x, y))
    return pts


def along(pts, t: float):
    """Position and heading (clockwise from up) at parameter t of a polyline."""
    f = min(max(t, 0.0), 0.9999) * (len(pts) - 1)
    i = int(f)
    u = f - i
    (x0, y0), (x1, y1) = pts[i], pts[i + 1]
    return x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, math.atan2(x1 - x0, y0 - y1)


def dilate_color(rgb: np.ndarray, a: np.ndarray, steps=64) -> np.ndarray:
    """Un-premultiplies and bleeds colour outwards so that filtering never pulls in black."""
    acc, w = rgb.copy(), a.copy()
    out = np.where(a[..., None] > 1e-4, rgb / np.maximum(a[..., None], 1e-4), 0)
    known = a > 0.02
    acc = out * known[..., None]
    w = known.astype(np.float32)
    level = 1
    while level <= steps:
        sa = sum(np.roll(acc, s, axis=ax) for s in (-level, level) for ax in (0, 1))
        sw = sum(np.roll(w, s, axis=ax) for s in (-level, level) for ax in (0, 1))
        fill = (w == 0) & (sw > 0)
        acc[fill] = sa[fill] / sw[fill][..., None]
        w[fill] = 1.0
        level *= 2
    mean = (rgb.sum(axis=(0, 1)) / max(a.sum(), 1e-3))
    acc[w == 0] = mean
    return acc


def height_to_normal(height: np.ndarray, strength: float) -> np.ndarray:
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-dx, dy, np.ones_like(height)])
    return n / np.linalg.norm(n, axis=2, keepdims=True)
