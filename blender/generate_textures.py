"""
HENGAN Chongqing Phase III digital-twin asset library
Procedural PBR textures, carton artwork, nameplates, safety labels and HMI art.

Run with a Python that has Pillow + numpy:
    <runtime python> blender/generate_textures.py
All output is written to blender/textures/ and is embedded into the GLBs at
export time.  Everything here is original artwork generated from code.
"""
from __future__ import annotations

import math
import os
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "textures"
OUT.mkdir(parents=True, exist_ok=True)

FONT_DIR = Path(r"C:\Windows\Fonts")
F_BOLD = FONT_DIR / "msyhbd.ttc"
F_CN = FONT_DIR / "msyh.ttc"
F_EN = FONT_DIR / "bahnschrift.ttf"
F_EN_B = FONT_DIR / "arialbd.ttf"
F_MONO = FONT_DIR / "consolab.ttf"


# ----------------------------------------------------------------------------
# small helpers
# ----------------------------------------------------------------------------
def font(size: int, kind: str = "cn_bold"):
    paths = {
        "cn_bold": F_BOLD,
        "cn": F_CN,
        "en": F_EN,
        "en_bold": F_EN_B,
        "mono": F_MONO,
    }
    return ImageFont.truetype(str(paths[kind]), size)


def hex_rgb(h: str):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def rgba(h, a=255):
    if isinstance(h, (tuple, list)):
        return (*h[:3], a)
    return (*hex_rgb(h), a)


def mix(c1, c2, t):
    return tuple(int(round(c1[i] * (1 - t) + c2[i] * t)) for i in range(3))


def save_jpg(img: Image.Image, name: str, quality: int = 89):
    img = img.convert("RGB")
    img.save(OUT / name, "JPEG", quality=quality, optimize=True, progressive=False)
    print("  wrote", name, f"{img.width}x{img.height}", (OUT / name).stat().st_size // 1024, "KB")


def save_png(img: Image.Image, name: str):
    img.save(OUT / name, "PNG", optimize=True)
    print("  wrote", name, f"{img.width}x{img.height}", (OUT / name).stat().st_size // 1024, "KB")


def periodic_noise(size, beta=1.7, seed=0, aniso=(1.0, 1.0)):
    """Tileable smooth noise generated in the Fourier domain, range ~0..1."""
    rng = np.random.default_rng(seed)
    fy = np.fft.fftfreq(size)[:, None] * aniso[1]
    fx = np.fft.fftfreq(size)[None, :] * aniso[0]
    f = np.sqrt(fx * fx + fy * fy)
    f[0, 0] = 1.0
    amp = 1.0 / np.power(f, beta)
    amp[0, 0] = 0.0
    phase = rng.uniform(0, 2 * math.pi, (size, size))
    spec = amp * np.exp(1j * phase)
    n = np.fft.ifft2(spec).real
    n -= n.min()
    n /= max(n.max(), 1e-8)
    return n.astype(np.float32)


def height_to_normal(height, strength=2.0):
    """height float array 0..1 -> tangent-space normal map image (tileable)."""
    gy, gx = np.gradient(height.astype(np.float32))
    nx = -gx * strength * height.shape[1] / 256.0
    ny = gy * strength * height.shape[0] / 256.0
    nz = np.ones_like(nx)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack(((nx / ln) * 0.5 + 0.5, (ny / ln) * 0.5 + 0.5, (nz / ln) * 0.5 + 0.5), axis=-1)
    return Image.fromarray(np.uint8(np.clip(rgb, 0, 1) * 255), "RGB")


def add_fine_grain(img: Image.Image, amount=5.0, seed=1):
    arr = np.asarray(img.convert("RGB")).astype(np.float32)
    rng = np.random.default_rng(seed)
    grain = rng.normal(0, amount, arr.shape[:2])[..., None]
    arr = np.clip(arr + grain, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, "RGB")


def draw_wave(draw, y0, amp, period, phase, width, height, fill, x0=0, x1=None):
    """Filled sine band from wave down to bottom of canvas."""
    x1 = x1 or width
    pts = [(x, y0 + amp * math.sin(2 * math.pi * (x + phase) / period)) for x in range(x0, x1 + 1, 4)]
    pts += [(x1, height), (x0, height)]
    draw.polygon(pts, fill=fill)


def draw_leaf(draw, cx, cy, w, h, angle_deg, fill):
    """A single stylised leaf / petal polygon (original brand motif)."""
    a = math.radians(angle_deg)
    ca, sa = math.cos(a), math.sin(a)
    pts = []
    for i in range(40):
        t = i / 39.0
        xx = (t * 2 - 1) * w * 0.5
        yy = math.sin(t * math.pi) * h * 0.5
        pts.append((cx + xx * ca - yy * sa, cy + xx * sa + yy * ca))
    for i in range(40):
        t = 1 - i / 39.0
        xx = (t * 2 - 1) * w * 0.5
        yy = -math.sin(t * math.pi) * h * 0.5
        pts.append((cx + xx * ca - yy * sa, cy + xx * sa + yy * ca))
    draw.polygon(pts, fill=fill)


def draw_logo(img: Image.Image, x, y, scale=1.0, light=True, compact=False):
    """Original HENGAN leaf-emblem lockup. x,y = top-left anchor."""
    d = ImageDraw.Draw(img)
    s = scale
    # orange emblem tile with two opposing leaves
    if light:
        tile = rgba("#F08A24")
        ink = (255, 255, 255)
        sub = (235, 238, 240)
    else:
        tile = rgba("#F08A24")
        ink = (22, 32, 42)
        sub = (35, 47, 58)
    r = int(44 * s)
    d.rounded_rectangle([x, y, x + 2 * r, y + 2 * r], radius=int(11 * s), fill=tile)
    draw_leaf(d, x + r - 11 * s, y + r, 44 * s, 23 * s, -42, rgba("#FFF7E6"))
    draw_leaf(d, x + r + 11 * s, y + r, 44 * s, 23 * s, 138, rgba("#FFE1B5"))
    # wordmark
    tx = x + 2 * r + int(16 * s)
    d.text((tx, y + int(3 * s)), "HENGAN", font=font(int(47 * s), "en_bold"), fill=ink)
    if not compact:
        d.text((tx + int(2 * s), y + int(52 * s)), "恒安纸业  ·  重庆三期", font=font(int(25 * s), "cn_bold"), fill=sub)
    return tx + int(250 * s)


def rounded_panel(img, xy, radius, fill, outline=None, width=1):
    ImageDraw.Draw(img).rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def draw_barcode(d, x, y, w, h, seed=7, fg=(20, 24, 28)):
    rng = random.Random(seed)
    cur = x
    while cur < x + w:
        bw = rng.choice([2, 2, 3, 4, 6])
        gap = rng.choice([2, 2, 3, 4])
        if cur + bw > x + w:
            break
        d.rectangle([cur, y, cur + bw - 1, y + h], fill=rgba(fg))
        cur += bw + gap
    # guard bars
    d.rectangle([x, y, x + 2, y + h + 7], fill=rgba(fg))
    d.rectangle([x + w - 3, y, x + w - 1, y + h + 7], fill=rgba(fg))


def draw_datamatrix(d, x, y, size=120, cell=10, seed=3, fg=(20, 28, 36)):
    rng = random.Random(seed)
    n = size // cell
    for j in range(n):
        for i in range(n):
            on = (i == 0 or j == n - 1) or rng.random() < 0.48
            if on:
                d.rectangle([x + i * cell, y + j * cell, x + (i + 1) * cell - 1, y + (j + 1) * cell - 1], fill=rgba(fg))


def label_title_strip(d, x, y, w, h, text, bg, fg, font_kind="cn_bold", size=34, radius=8):
    d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=rgba(bg))
    d.text((x + w / 2, y + h / 2 - 1), text, font=font(size, font_kind), fill=rgba(fg), anchor="mm")


# ----------------------------------------------------------------------------
# 1. tileable PBR surfaces
# ----------------------------------------------------------------------------
def make_paint(name, base_hex, seed, roughness=0.42, dirt=0.10, scratch=0.5, size=768):
    base = np.array(hex_rgb(base_hex), dtype=np.float32) / 255.0
    n1 = periodic_noise(size, beta=2.0, seed=seed)
    n2 = periodic_noise(size, beta=1.0, seed=seed + 17)
    n3 = periodic_noise(size, beta=0.5, seed=seed + 31)
    # soft mottling, orange-peel micro texture, a few brighter scuffs
    shade = 0.84 + 0.28 * n1 + 0.05 * (n2 - 0.5) + 0.035 * (n3 - 0.5)
    rgb = np.clip(base[None, None, :] * shade[..., None], 0, 1)
    # slight cool/warm drift in dirt
    rgb[..., 0] += (n1 - 0.5) * 0.025
    rgb[..., 2] -= (n1 - 0.5) * 0.02
    rgb = np.clip(rgb, 0, 1)
    img = Image.fromarray(np.uint8(rgb * 255), "RGB")
    d = ImageDraw.Draw(img, "RGBA")
    rng = random.Random(seed)
    # hairline scuffs: light and dark
    for _ in range(int(26 * scratch)):
        x, y = rng.uniform(0, size), rng.uniform(0, size)
        ln = rng.uniform(8, 70)
        ang = rng.uniform(-0.25, 0.25) + (math.pi / 2 if rng.random() < 0.2 else 0)
        x2, y2 = x + math.cos(ang) * ln, y + math.sin(ang) * ln
        light = rng.random() < 0.6
        col = (255, 255, 255, rng.randint(10, 34)) if light else (0, 0, 0, rng.randint(12, 34))
        d.line([(x, y), (x2, y2)], fill=col, width=rng.choice([1, 1, 2]))
    # tiny chips
    for _ in range(int(10 * dirt * 30)):
        x, y = rng.uniform(0, size), rng.uniform(0, size)
        rr = rng.uniform(0.5, 2.2)
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=(190, 195, 200, rng.randint(12, 45)))
    img = img.filter(ImageFilter.GaussianBlur(0.35))
    save_jpg(add_fine_grain(img, 2.0, seed + 5), name, quality=88)


def make_metal_brushed():
    size = 1024
    # long streaks along U (x)
    n = periodic_noise(size, beta=1.4, seed=11, aniso=(0.05, 5.0))
    n2 = periodic_noise(size, beta=0.8, seed=12, aniso=(0.03, 6.0))
    fine = np.array([random.Random(4).uniform(-1, 1) for _ in range(size)], dtype=np.float32)
    rows = np.tile(fine[:, None], (1, size))
    val = 0.62 + 0.22 * n + 0.10 * n2 + 0.045 * rows
    base = np.array([0.78, 0.80, 0.815], dtype=np.float32)
    rgb = np.clip(base[None, None, :] * (0.62 + 0.55 * val[..., None] / 0.86), 0, 1)
    img = Image.fromarray(np.uint8(rgb * 255), "RGB")
    save_jpg(add_fine_grain(img, 1.6, 41), "metal_brushed.jpg", 89)


def make_metal_galvanized():
    size = 768
    rng = np.random.default_rng(23)
    # crystalline spangle: Voronoi-ish cells computed from jittered grid
    cells = 22
    pts = rng.uniform(0, 1, (cells * cells, 2))
    gx, gy = np.meshgrid(np.linspace(0, 1, cells, endpoint=False), np.linspace(0, 1, cells, endpoint=False))
    centers = np.stack([gx.ravel() + 0.5 / cells, gy.ravel() + 0.5 / cells], axis=1) + rng.uniform(-0.3, 0.3, (cells * cells, 2)) / cells
    centers %= 1.0
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
    best = np.full((size, size), 99.0, dtype=np.float32)
    second = np.full((size, size), 99.0, dtype=np.float32)
    cellv = np.zeros((size, size), dtype=np.float32)
    cvals = rng.uniform(0.28, 0.72, cells * cells).astype(np.float32)
    for idx, (cx, cy) in enumerate(centers):
        dx = np.abs(xx - cx); dx = np.minimum(dx, 1 - dx)
        dy = np.abs(yy - cy); dy = np.minimum(dy, 1 - dy)
        dist = dx * dx + dy * dy
        m = dist < best
        second = np.where(m, best, np.minimum(second, dist))
        cellv = np.where(m, cvals[idx], cellv)
        best = np.where(m, dist, best)
    edge = np.sqrt(second) - np.sqrt(best)
    spangle = cellv + 0.16 * np.exp(-edge * 35) - 0.1
    n = periodic_noise(size, 2.2, 44)
    base = np.array([0.66, 0.69, 0.71], dtype=np.float32)
    rgb = np.clip(base[None, None, :] * (0.68 + 0.55 * spangle[..., None] + 0.14 * (n[..., None] - 0.5)), 0, 1)
    img = Image.fromarray(np.uint8(rgb * 255), "RGB")
    save_jpg(add_fine_grain(img, 2.5, 48), "metal_galvanized.jpg", 88)


def make_deck_plate():
    size = 768
    n = periodic_noise(size, 1.6, 61)
    base = np.array(hex_rgb("#666D73"), dtype=np.float32) / 255.0
    rgb = np.clip(base[None, None, :] * (0.75 + 0.4 * n[..., None]), 0, 1)
    img = Image.fromarray(np.uint8(rgb * 255), "RGB")
    d = ImageDraw.Draw(img, "RGBA")
    # raised diamond tread pattern, repeated 8x8, two alternating directions
    step = size // 8
    for j in range(8):
        for i in range(8):
            cx = i * step + step // 2
            cy = j * step + step // 2
            ang = 0.7 if (i + j) % 2 == 0 else -0.7
            w, h = step * 0.42, step * 0.12
            # rotated capsule as polygon
            pts = []
            for a in np.linspace(0, 2 * math.pi, 14, endpoint=False):
                px, py = math.cos(a) * w / 2, math.sin(a) * h / 2
                pts.append((cx + px * math.cos(ang) - py * math.sin(ang), cy + px * math.sin(ang) + py * math.cos(ang)))
            shadow = [(x + 2.5, y + 3.5) for x, y in pts]
            d.polygon(shadow, fill=(10, 12, 14, 135))
            d.polygon(pts, fill=(155, 162, 168, 235), outline=(88, 94, 100, 255))
            hi = [(cx + (x - cx) * 0.72, cy + (y - cy) * 0.72 - 1) for x, y in pts[:7]]
            d.polygon(hi, fill=(198, 205, 210, 130))
    img = img.filter(ImageFilter.GaussianBlur(0.45))
    save_jpg(img, "deck_plate.jpg", 89)
    # height for normal
    h = np.full((size, size), 0.35, dtype=np.float32)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    for j in range(8):
        for i in range(8):
            cx = i * step + step // 2
            cy = j * step + step // 2
            ang = 0.7 if (i + j) % 2 == 0 else -0.7
            dx, dy = xx - cx, yy - cy
            rx = dx * math.cos(ang) + dy * math.sin(ang)
            ry = -dx * math.sin(ang) + dy * math.cos(ang)
            m = (np.abs(rx) < step * 0.21) & (np.abs(ry) < step * 0.06)
            h = np.where(m, 0.85, h)
    # smooth mask
    hs = np.asarray(Image.fromarray(np.uint8(h * 255), "L").filter(ImageFilter.GaussianBlur(1.6)), dtype=np.float32) / 255.0
    save_jpg(height_to_normal(hs, strength=3.5), "deck_plate_normal.jpg", 90)


def make_rubber():
    size = 512
    n = periodic_noise(size, 1.0, 71)
    n2 = periodic_noise(size, 0.35, 72)
    base = np.array([0.052, 0.056, 0.060], dtype=np.float32)
    rgb = np.clip(base[None, None, :] * (0.72 + 0.5 * n[..., None] + 0.2 * (n2[..., None] - 0.5)), 0, 1)
    img = Image.fromarray(np.uint8(rgb * 255), "RGB")
    save_jpg(add_fine_grain(img, 2.2, 74), "rubber.jpg", 88)


def make_wood():
    size = 1024
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
    # warped annual rings flowing along X (U). periodic in both directions.
    w1 = periodic_noise(size, 1.8, 81, aniso=(0.45, 1.8))
    w2 = periodic_noise(size, 1.2, 82, aniso=(0.2, 3.0))
    warp = 0.22 * (w1 - 0.5) + 0.10 * (w2 - 0.5)
    rings = 0.5 + 0.5 * np.sin(2 * math.pi * (yy * 7.0 + warp * 2.4 + 0.06 * np.sin(2 * math.pi * (xx * 2 + yy))))
    sharp = np.power(rings, 2.6)
    # fine fibres elongated along X
    fib = periodic_noise(size, 0.9, 83, aniso=(0.05, 5.5))
    fib2 = periodic_noise(size, 0.4, 84, aniso=(0.02, 9.0))
    h = 0.55 * sharp + 0.22 * fib + 0.10 * fib2
    h = (h - h.min()) / (h.max() - h.min())
    c_dark = np.array(hex_rgb("#6E4B2B"), dtype=np.float32) / 255
    c_mid = np.array(hex_rgb("#A77A4A"), dtype=np.float32) / 255
    c_light = np.array(hex_rgb("#CDA571"), dtype=np.float32) / 255
    t = np.clip((h - 0.15) / 0.8, 0, 1)
    col = np.where(t[..., None] < 0.5, c_dark + (c_mid - c_dark) * (t[..., None] * 2), c_mid + (c_light - c_mid) * (t[..., None] * 2 - 1))
    # broad tone variation per board (along V)
    tone = periodic_noise(size, 2.1, 85, aniso=(0.12, 4.0))
    col = col * (0.80 + 0.38 * tone[..., None])
    # knots: a few dark swirling spots
    rng = np.random.default_rng(86)
    for (kx, ky, kr) in [(0.24, 0.42, 0.045), (0.71, 0.83, 0.035), (0.52, 0.12, 0.028)]:
        d = np.sqrt((xx - kx) ** 2 + ((yy - ky) * 0.55) ** 2)
        m = np.exp(-(d / kr) ** 2)
        swirl = 0.5 + 0.5 * np.sin(2 * math.pi * (d / kr) * 3.5)
        col = col * (1 - 0.55 * m[..., None]) + np.array([0.26, 0.17, 0.09]) * 0.55 * m[..., None]
        col *= (1 - 0.12 * (swirl * m)[..., None])
    img = Image.fromarray(np.uint8(np.clip(col, 0, 1) * 255), "RGB")
    # subtle saw kerfs / scratches
    d = ImageDraw.Draw(img, "RGBA")
    for _ in range(22):
        x = rng.uniform(0, size); y = rng.uniform(0, size)
        ln = rng.uniform(20, 160)
        d.line([(x, y), (x + ln, y + rng.uniform(-5, 5))], fill=(42, 27, 14, int(rng.integers(15, 45))), width=1)
    save_jpg(add_fine_grain(img, 2.0, 87), "wood_basecolor.jpg", 90)
    save_jpg(height_to_normal(np.clip(h * 0.7 + 0.3 * fib, 0, 1), strength=2.4), "wood_normal.jpg", 90)
    rough = 0.62 + 0.22 * (1 - sharp) + 0.10 * (fib - 0.5)
    rimg = Image.fromarray(np.uint8(np.clip(rough, 0, 1) * 255), "L").convert("RGB")
    save_jpg(rimg, "wood_roughness.jpg", 85)


def make_cardboard():
    for name, base_hex, seed in [("cardboard_kraft.jpg", "#B4895A", 91), ("cardboard_white.jpg", "#E8E4DA", 92)]:
        size = 768
        base = np.array(hex_rgb(base_hex), dtype=np.float32) / 255.0
        n = periodic_noise(size, 1.9, seed)
        n2 = periodic_noise(size, 0.7, seed + 3)
        # corrugated flute hint: fine vertical ripples
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
        flute = 0.5 + 0.5 * np.sin(2 * math.pi * (xx * 52 + 0.4 * np.sin(2 * math.pi * yy * 3)))
        shade = 0.86 + 0.20 * n + 0.08 * (n2 - 0.5) + 0.035 * (flute - 0.5)
        rgb = np.clip(base[None, None, :] * shade[..., None], 0, 1)
        # a few dark specks / fibres
        img = Image.fromarray(np.uint8(rgb * 255), "RGB")
        d = ImageDraw.Draw(img, "RGBA")
        rng = random.Random(seed)
        for _ in range(260):
            x, y = rng.uniform(0, size), rng.uniform(0, size)
            ln = rng.uniform(2, 8)
            d.line([(x, y), (x + ln, y + rng.uniform(-2, 2))], fill=(70, 48, 28, rng.randint(12, 38)), width=1)
        save_jpg(add_fine_grain(img, 2.2, seed + 9), name, 88)


def make_film():
    size = 1024
    # stretched-film wrinkles: medium folds + crisp micro creases
    n1 = periodic_noise(size, 2.3, 101, aniso=(0.8, 1.6))
    n2 = periodic_noise(size, 1.3, 102, aniso=(1.0, 2.4))
    n3 = periodic_noise(size, 0.6, 103, aniso=(2.2, 0.7))
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
    folds = np.exp(-((np.abs(n1 - 0.5) * 9.0) ** 2)) * (0.6 + 0.4 * n2)
    height = 0.55 * n1 + 0.25 * n2 + 0.16 * folds + 0.06 * n3
    height = (height - height.min()) / (height.max() - height.min())
    save_jpg(height_to_normal(height, strength=9.0), "film_normal.jpg", 93)
    rough = 0.055 + 0.22 * (folds * 1.3) + 0.07 * n3
    rimg = Image.fromarray(np.uint8(np.clip(rough, 0, 1) * 255), "L").convert("RGB")
    save_jpg(rimg, "film_roughness.jpg", 86)
    base = np.array([0.93, 0.95, 0.96], dtype=np.float32)
    rgb = np.clip(base[None, None, :] * (0.88 + 0.17 * n1[..., None] + 0.08 * (n3[..., None] - 0.5)), 0, 1)
    save_jpg(Image.fromarray(np.uint8(rgb * 255), "RGB"), "film_basecolor.jpg", 88)


def make_paper_roll():
    # tall jumbo tissue roll: wound layers + fibre, tileable
    w, h = 1024, 1024
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w; v = yy / h
    n = periodic_noise(1024, 1.3, 111)
    n2 = periodic_noise(1024, 0.6, 112, aniso=(4.0, 1.0))
    # faint winding rings (u wraps around the roll, v along its length)
    rings = 0.5 + 0.5 * np.sin(2 * math.pi * (v * 10 + 0.15 * np.sin(2 * math.pi * u * 2)))
    tone = 0.90 + 0.12 * n + 0.05 * (rings - 0.5) + 0.03 * (n2 - 0.5)
    base = np.array([0.925, 0.932, 0.925], dtype=np.float32)
    rgb = np.clip(base[None, None, :] * tone[..., None], 0, 1)
    rgb[..., 2] += 0.012 * (n - 0.5)
    save_jpg(add_fine_grain(Image.fromarray(np.uint8(rgb * 255), "RGB"), 1.6, 113), "paper_roll.jpg", 89)
    hn = 0.5 + 0.25 * (rings - 0.5) + 0.2 * (n2 - 0.5) + 0.1 * (n - 0.5)
    save_jpg(height_to_normal(hn, strength=1.8), "paper_roll_normal.jpg", 90)


# ----------------------------------------------------------------------------
# 2. printed carton artwork atlases
# ----------------------------------------------------------------------------
def _tissue_tile_base(w, h, c_bg, c_bg2, seed):
    """Pale branded carton face: brand header + soft gradient field."""
    g = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top = np.array(hex_rgb(c_bg), dtype=np.float32) / 255
    bot = np.array(hex_rgb(c_bg2), dtype=np.float32) / 255
    rgb = top[None, None, :] * (1 - g) + bot[None, None, :] * g
    n = periodic_noise(1024, 1.4, seed)
    n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32) / 255
    rgb = rgb * (0.975 + 0.05 * n[..., None])
    return Image.fromarray(np.uint8(np.clip(rgb, 0, 1) * 255), "RGB")


def make_tissue_atlas():
    W, H = 2048, 1536
    atlas = Image.new("RGB", (W, H), (242, 242, 238))
    tw, th = 1024, 512
    specs = [
        # name, main color, deep color, light tint, accent
        ("云感柔肤", "#2C9FD6", "#0F5D90", "#DDF3FD", "#FFFFFF", "COTTONY SOFT", "抽纸 · 3层×100抽  |  6包/提", "#F7FCFF"),
        ("茶语柔韧", "#C89A4A", "#77521F", "#FAF0DC", "#FFFDF5", "TEA SILK", "抽纸 · 3层×120抽  |  6包/提", "#FFF9EC"),
        ("纯棉柔肤", "#D58C97", "#8A4A59", "#FBEDEF", "#FFFFFF", "PURE COTTON", "抽纸 · 3层×100抽  |  6包/提", "#FFF8F8"),
        ("清新柔韧", "#4EAD9A", "#1E6B60", "#E4F6F1", "#FFFFFF", "FRESH TOUCH", "抽纸 · 3层×100抽  |  6包/提", "#F5FFFC"),
    ]
    for idx, (name, c_main, c_deep, c_light, c_ink, en, spec, bg) in enumerate(specs):
        tile = _tissue_tile_base(tw, th, bg, c_light, 120 + idx)
        d = ImageDraw.Draw(tile, "RGBA")
        # ---- header: white band with brand lockup ----
        d.rectangle([0, 0, tw, 86], fill=(250, 250, 247, 255))
        draw_logo(tile, 28, 14, 0.62, light=False, compact=False)
        d.text((tw - 34, 28), "HENGAN  ·  纸品", font=font(25, "cn_bold"), fill=rgba("#243440"), anchor="ra")
        d.text((tw - 34, 59), "重庆三期智能制造基地", font=font(18, "cn"), fill=(92, 102, 110), anchor="ra")
        d.line([(0, 86), (tw, 86)], fill=rgba(c_main), width=5)
        # ---- hero colour field ----
        field_top = 92
        # sweeping ribbons
        for k, (off, amp, wdt, alpha) in enumerate([(300, 46, 130, 70), (340, 58, 90, 60), (380, 38, 55, 45)]):
            pts_top = [(x, field_top + off + amp * math.sin(2 * math.pi * (x / tw) * 1.15 + k * 0.9 + idx * 0.5)) for x in range(-20, tw + 21, 8)]
            pts = pts_top + [(x, th) for x in range(tw, -21, -8)]
            d.polygon(pts, fill=rgba(c_main, alpha))
        # abstract petals on the right
        for ang, dx, dy, sc, col in [(-32, -20, -6, 1.0, "#FFFFFF"), (36, 34, -14, 0.82, c_main), (110, 66, 34, 0.62, "#FFFFFF")]:
            petal = Image.new("RGBA", (400, 300), (0, 0, 0, 0))
            pd = ImageDraw.Draw(petal)
            draw_leaf(pd, 200, 150, 300 * sc, 170 * sc, 0, rgba(col, 75 if col == "#FFFFFF" else 120))
            petal = petal.rotate(ang, resample=Image.Resampling.BICUBIC, center=(200, 150))
            tile.paste(petal, (tw - 370 + dx, 132 + dy), petal)
        # brand product title
        d.text((54, 126), "心相印  ·  HENGAN", font=font(26, "cn_bold"), fill=rgba(c_deep))
        d.text((48, 162), name, font=font(118, "cn_bold"), fill=rgba(c_deep))
        # accent underline
        d.rounded_rectangle([56, 314, 300, 324], radius=5, fill=rgba(c_main))
        d.text((58, 338), en, font=font(31, "en_bold"), fill=rgba(c_deep, 220))
        # badges
        bx, by = 58, 394
        d.rounded_rectangle([bx, by, bx + 252, by + 56], radius=12, fill=rgba(c_deep))
        d.text((bx + 126, by + 27), spec.split("|")[0].strip(), font=font(26, "cn_bold"), fill=(255, 255, 255), anchor="mm")
        d.rounded_rectangle([bx + 264, by, bx + 420, by + 56], radius=12, fill=rgba("#FFFFFF", 215), outline=rgba(c_deep), width=2)
        d.text((bx + 342, by + 27), specs[idx][6].split("|")[1].strip() if "|" in specs[idx][6] else "6包/提", font=font(23, "cn_bold"), fill=rgba(c_deep), anchor="mm")
        # right-bottom round seal
        cx, cy, rr = tw - 122, th - 110, 68
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=rgba("#FFFFFF", 225), outline=rgba(c_main), width=5)
        d.ellipse([cx - rr + 9, cy - rr + 9, cx + rr - 9, cy + rr - 9], outline=rgba(c_main, 130), width=2)
        d.text((cx, cy - 20), "100%", font=font(33, "en_bold"), fill=rgba(c_deep), anchor="mm")
        d.text((cx, cy + 18), "原生木浆", font=font(21, "cn_bold"), fill=rgba(c_deep), anchor="mm")
        # footer strip
        d.rectangle([0, th - 44, tw, th], fill=rgba(c_deep))
        d.text((30, th - 22), "HENGAN 恒安纸业  ·  心相印系列  ·  重庆三期", font=font(20, "cn_bold"), fill=(255, 255, 255), anchor="lm")
        d.text((tw - 30, th - 22), f"SKU  HGN-TS-{2026 + idx:04d}", font=font(19, "mono"), fill=(255, 255, 255, 220), anchor="rm")
        atlas.paste(tile, ((idx % 2) * tw, (idx // 2) * th))
    # top-face designs: pale carton top with band + tape line, original handling icons
    for k in range(2):
        tile = _tissue_tile_base(tw, th, "#FFFFFF", "#EEF1F1", 140 + k)
        d = ImageDraw.Draw(tile, "RGBA")
        # central tape seam
        d.rectangle([0, th // 2 - 24, tw, th // 2 + 24], fill=(218, 194, 155, 255))
        d.line([(0, th // 2 - 24), (tw, th // 2 - 24)], fill=(170, 143, 104, 255), width=2)
        d.line([(0, th // 2 + 24), (tw, th // 2 + 24)], fill=(170, 143, 104, 255), width=2)
        # brand on top
        draw_logo(tile, 44, 44, 0.72, light=False, compact=False)
        d.text((tw - 48, 70), "抽纸系列  ·  FACIAL TISSUE", font=font(29, "cn_bold"), fill=rgba("#26323C"), anchor="ra")
        c = "#2C9FD6" if k == 0 else "#C89A4A"
        d.rounded_rectangle([tw - 340, th - 120, tw - 48, th - 54], radius=10, fill=rgba(c))
        d.text((tw - 194, th - 87), "箱装规格  6提 × 24包", font=font(25, "cn_bold"), fill=(255, 255, 255), anchor="mm")
        # handling icons: up arrows, keep dry, recycle-ish original arrows
        for i, txt in enumerate(["↑↑", "☂", "♻"]):
            x = 60 + i * 86
            d.rectangle([x, th - 130, x + 62, th - 68], outline=rgba("#33414C"), width=3)
            d.text((x + 31, th - 100), txt, font=font(36, "en_bold"), fill=rgba("#33414C"), anchor="mm")
        atlas.paste(tile, (k * tw, 2 * th))
    # paper-print grain to integrate vector graphics
    atlas = add_fine_grain(atlas, 2.2, 150)
    save_jpg(atlas, "print_tissue_atlas.jpg", 92)


def _kraft_tile_base(w, h, seed, tint="#B78A59"):
    g = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top = np.array(hex_rgb(tint), dtype=np.float32) / 255
    rgb = top[None, None, :] * (0.93 + 0.10 * (1 - g))
    n = periodic_noise(1024, 1.5, seed)
    n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32) / 255
    rgb = rgb * (0.88 + 0.22 * n[..., None])
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32) / max(w, h)
    flute = 0.5 + 0.5 * np.sin(2 * math.pi * (xx * 44 + 0.4 * np.sin(2 * math.pi * yy * 3)))
    rgb *= (0.985 + 0.03 * flute[..., None])
    return Image.fromarray(np.uint8(np.clip(rgb, 0, 1) * 255), "RGB")


def make_kraft_atlas():
    W, H = 2048, 1536
    atlas = Image.new("RGB", (W, H), (180, 137, 89))
    tw, th = 1024, 512
    ink = (46, 32, 21)
    ink2 = (79, 54, 32)
    designs = [
        ("牛皮纸卷", "KRAFT PAPER ROLL", "原生木浆 · 高强耐破", "规格  60g/m² × 0.9m × 1200m", "12 卷 / 托", "#3F5B3A"),
        ("牛皮包装纸", "KRAFT WRAPPING PAPER", "高韧长纤维 · 均匀匀度", "规格  80g/m² × 0.8m × 1000m", "10 卷 / 托", "#7A3B27"),
        ("本色牛皮箱板纸", "KRAFT LINER BOARD", "高环压 · 抗回潮", "规格  120g/m² × 1.2m × 900m", "8 卷 / 托", "#3F5B3A"),
        ("牛皮纸品", "HENGAN KRAFT", "重庆三期 · 成品仓", "批号  CQ3-KR-2603  |  A 级", "栈板码放 · 禁止倒置", "#7A3B27"),
    ]
    for idx, (name, en, tag, spec, qty, accent) in enumerate(designs):
        tile = _kraft_tile_base(tw, th, 200 + idx, tint=["#BD9160", "#B88B59", "#C09562", "#B48556"][idx])
        d = ImageDraw.Draw(tile, "RGBA")
        # double rule frame
        d.rectangle([22, 20, tw - 22, th - 20], outline=rgba(ink, 205), width=5)
        d.rectangle([32, 30, tw - 32, th - 30], outline=rgba(ink, 110), width=2)
        # top brand line
        d.rectangle([32, 30, tw - 32, 116], fill=rgba("#F1E2C8", 190))
        draw_logo(tile, 48, 40, 0.63, light=False, compact=True)
        d.text((tw - 54, 58), "恒安纸业 · 重庆三期", font=font(28, "cn_bold"), fill=rgba(ink), anchor="ra")
        d.text((tw - 54, 92), "CHONGQING PHASE III  ·  KRAFT DIVISION", font=font(15, "en"), fill=rgba(ink2), anchor="ra")
        d.line([(32, 116), (tw - 32, 116)], fill=rgba(ink), width=4)
        # large product name
        d.text((60, 140), name, font=font(94 if len(name) <= 5 else 78, "cn_bold"), fill=rgba(ink))
        d.text((66, 268), en, font=font(34, "en_bold"), fill=rgba(ink, 230))
        d.rounded_rectangle([64, 320, 64 + 380, 368], radius=5, fill=rgba(accent))
        d.text((84, 344), tag, font=font(25, "cn_bold"), fill=(247, 238, 220), anchor="lm")
        # spec table lines
        d.text((66, 390), spec, font=font(24, "cn_bold"), fill=rgba(ink2))
        d.text((66, 438), f"托装  {qty}    毛重  约 780 kg    净重  约 740 kg", font=font(20, "cn"), fill=rgba(ink2))
        # right stamp / handling icons
        cx, cy = tw - 150, 236
        d.ellipse([cx - 88, cy - 88, cx + 88, cy + 88], outline=rgba(accent, 220), width=7)
        d.ellipse([cx - 74, cy - 74, cx + 74, cy + 74], outline=rgba(accent, 130), width=2)
        d.text((cx, cy - 26), "HENGAN", font=font(28, "en_bold"), fill=rgba(accent), anchor="mm")
        d.text((cx, cy + 10), "QC PASS", font=font(25, "en_bold"), fill=rgba(accent), anchor="mm")
        d.text((cx, cy + 43), "CQ3 · 03", font=font(19, "mono"), fill=rgba(accent), anchor="mm")
        # bottom icons
        ix = tw - 340
        for i, kind in enumerate(["up", "keepdry", "recycle", "stack"]):
            x = ix + i * 62
            d.rectangle([x, th - 92, x + 46, th - 46], outline=rgba(ink2), width=3)
            if kind == "up":
                d.line([(x + 23, th - 56), (x + 23, th - 84)], fill=rgba(ink), width=5)
                d.polygon([(x + 15, th - 76), (x + 23, th - 88), (x + 31, th - 76)], fill=rgba(ink))
                d.line([(x + 13, th - 55), (x + 33, th - 55)], fill=rgba(ink), width=4)
            elif kind == "keepdry":
                d.pieslice([x + 10, th - 86, x + 36, th - 58], 180, 360, fill=rgba(ink))
                d.line([(x + 8, th - 56), (x + 38, th - 84)], fill=rgba(ink2), width=3)
            elif kind == "recycle":
                d.text((x + 23, th - 68), "♻", font=font(30, "en_bold"), fill=rgba(ink), anchor="mm")
            else:
                for j in range(3):
                    d.rectangle([x + 9 + j * 2, th - 82 + j * 9, x + 37 - j * 2, th - 73 + j * 9], outline=rgba(ink), width=2)
        d.text((66, th - 62), "贮存：阴凉干燥处，避免阳光直射 · 防潮防压", font=font(19, "cn"), fill=rgba(ink2))
        d.text((66, th - 42), f"LOT  CQ3-2026-03-{idx + 17:02d}      MADE IN CHINA", font=font(15, "mono"), fill=rgba(ink2, 220))
        atlas.paste(tile, ((idx % 2) * tw, (idx // 2) * th))
    # tops
    for k in range(2):
        tile = _kraft_tile_base(tw, th, 240 + k, tint="#BC8E5B")
        d = ImageDraw.Draw(tile, "RGBA")
        d.rectangle([22, 20, tw - 22, th - 20], outline=rgba(ink, 200), width=5)
        d.text((58, 50), "HENGAN", font=font(86, "en_bold"), fill=rgba(ink))
        d.text((62, 150), "恒安纸业 · 牛皮纸品", font=font(44, "cn_bold"), fill=rgba(ink2))
        d.text((62, th - 135), "此面向上  ·  THIS SIDE UP", font=font(40, "cn_bold"), fill=rgba(ink))
        # big up arrows
        ax = 820
        for i in range(3):
            x = ax + i * 50
            d.line([(x, th - 62), (x, th - 150)], fill=rgba(ink), width=12)
            d.polygon([(x - 22, th - 135), (x, th - 175), (x + 22, th - 135)], fill=rgba(ink))
        # tape band
        d.rectangle([0, th // 2 - 20, tw, th // 2 + 20], fill=(222, 198, 161, 255))
        d.line([(0, th // 2 - 20), (tw, th // 2 - 20)], fill=(160, 133, 94, 255), width=2)
        d.line([(0, th // 2 + 20), (tw, th // 2 + 20)], fill=(160, 133, 94, 255), width=2)
        atlas.paste(tile, (k * tw, 2 * th))
    atlas = add_fine_grain(atlas, 2.0, 250)
    save_jpg(atlas, "print_kraft_atlas.jpg", 92)


def make_roll_art():
    # two wrap bands (blue / gold) in one 2048x512 image; each panel wraps a jumbo roll
    W, H = 2048, 512
    img = Image.new("RGB", (W, H), (235, 240, 242))
    for k, (c1, c2, c3, name, en, bg) in enumerate([
        ("#0F5C8E", "#2C9FD6", "#BFE9FA", "云感柔肤", "COTTONY SOFT · JUMBO ROLL", "#EAF7FD"),
        ("#7A4E1E", "#C89A4A", "#F6E6C4", "茶语柔韧", "TEA SILK · JUMBO ROLL", "#FCF4E5"),
    ]):
        panel = Image.new("RGB", (1024, 512), hex_rgb(bg))
        d = ImageDraw.Draw(panel, "RGBA")
        # waves wrapping horizontally
        for j, (off, amp, alpha) in enumerate([(240, 60, 255), (330, 44, 200), (420, 36, 140)]):
            pts = [(x, off + amp * math.sin(2 * math.pi * x / 1024 * 2 + k * 0.8 + j * 0.6)) for x in range(-10, 1030, 6)]
            pts += [(1024, 512), (-10, 512)]
            d.polygon(pts, fill=rgba(c2 if j else c1, alpha))
        # big ring motif
        for r, al in [(150, 48), (112, 70), (74, 100)]:
            d.ellipse([820 - r, 126 - r, 820 + r, 126 + r], outline=rgba("#FFFFFF", al), width=18)
        # brand tile repeated twice (front + back of roll)
        for xx in (36, 552):
            draw_logo(panel, xx, 26, 0.68, light=False, compact=True)
        d.text((48, 138), name, font=font(112, "cn_bold"), fill=(255, 255, 255))
        d.text((52, 270), en, font=font(30, "en_bold"), fill=(255, 255, 255, 235))
        d.rounded_rectangle([52, 322, 310, 376], radius=10, fill=rgba("#FFFFFF", 230))
        d.text((181, 348), "大卷纸 · 3层×800g", font=font(24, "cn_bold"), fill=rgba(c1), anchor="mm")
        d.text((52, 412), "HENGAN 恒安纸业  ·  心相印系列  ·  重庆三期", font=font(22, "cn_bold"), fill=(255, 255, 255, 235))
        d.text((972, 456), f"HGN-JR-{k + 1:02d}", font=font(22, "mono"), fill=(255, 255, 255, 220), anchor="rm")
        img.paste(panel, (k * 1024, 0))
    save_jpg(add_fine_grain(img, 2.0, 301), "print_roll_band.jpg", 92)


def make_kraft_wrap():
    W, H = 1024, 512
    tile = _kraft_tile_base(W, H, 310, tint="#B98C5B")
    d = ImageDraw.Draw(tile, "RGBA")
    ink = (48, 33, 22)
    # 2 repeats for wrapping around roll
    for ox in (0, 512):
        sub = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sub)
        sd.ellipse([300, 22, 440, 162], outline=rgba("#3F5B3A", 210), width=7)
        sd.text((370, 80), "HQ", font=font(44, "en_bold"), fill=rgba("#3F5B3A"), anchor="mm")
        sd.text((370, 120), "CQ3", font=font(18, "mono"), fill=rgba("#3F5B3A"), anchor="mm")
        sd.text((38, 106), "HENGAN", font=font(74, "en_bold"), fill=rgba(ink))
        sd.text((42, 190), "恒安纸业 · 牛皮纸卷", font=font(40, "cn_bold"), fill=rgba(ink))
        sd.rounded_rectangle([40, 252, 300, 302], radius=5, fill=rgba("#3F5B3A"))
        sd.text((58, 277), "KRAFT PAPER · 60 g/m²", font=font(22, "en_bold"), fill=(242, 232, 214), anchor="lm")
        sd.text((40, 330), "幅宽 900 mm  |  卷径 1200 mm", font=font(23, "cn_bold"), fill=rgba(ink))
        sd.line([(40, 376), (470, 376)], fill=rgba(ink, 180), width=3)
        sd.text((40, 394), "重庆三期成品库  ·  防潮 / 防压 / 禁止倒置", font=font(21, "cn"), fill=rgba(ink))
        sd.text((40, 436), "LOT CQ3-KR-2603-A     BATCH 03", font=font(17, "mono"), fill=rgba(ink, 220))
        # up arrows
        for i in range(3):
            x = 420 + i * 22 if ox == 0 else 420 + i * 22
        tile.paste(sub, (ox, 0), sub)
    # up arrows at center
    for i in range(3):
        x = 478 + i * 26
        d.line([(x, 430), (x, 480)], fill=rgba(ink), width=7)
        d.polygon([(x - 13, 468), (x, 444), (x + 13, 468)], fill=rgba(ink))
    save_jpg(add_fine_grain(tile, 2.0, 311), "print_kraft_wrap.jpg", 91)


# ----------------------------------------------------------------------------
# 3. hazard graphics, nameplates, labels
# ----------------------------------------------------------------------------
def make_chevron():
    size = 512
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    band = ((xx + yy) // 64) % 2
    arr = np.zeros((size, size, 3), dtype=np.float32)
    yellow = np.array(hex_rgb("#F2B21E"), dtype=np.float32) / 255
    black = np.array(hex_rgb("#181B1E"), dtype=np.float32) / 255
    arr[:] = np.where(band[..., None] == 0, black, yellow)
    n = periodic_noise(size, 1.2, 401)
    arr *= (0.82 + 0.30 * n[..., None])
    img = Image.fromarray(np.uint8(np.clip(arr, 0, 1) * 255), "RGB")
    d = ImageDraw.Draw(img, "RGBA")
    rng = random.Random(402)
    for _ in range(70):
        x, y = rng.uniform(0, size), rng.uniform(0, size)
        ln = rng.uniform(4, 28)
        d.line([(x, y), (x + ln, y + rng.uniform(-8, 8))], fill=(60, 55, 45, rng.randint(20, 70)), width=rng.choice([1, 2]))
    img = img.filter(ImageFilter.GaussianBlur(0.35))
    save_jpg(add_fine_grain(img, 3.0, 403), "label_chevron.jpg", 90)


def _warning_tile(w, h, title, sub, icon="mech", code="W-001"):
    img = Image.new("RGB", (w, h), hex_rgb("#F1BE24"))
    d = ImageDraw.Draw(img, "RGBA")
    # black border frame
    d.rounded_rectangle([10, 10, w - 10, h - 10], radius=18, outline=(20, 21, 22), width=10)
    d.rounded_rectangle([28, 28, w - 28, h - 28], radius=10, outline=(20, 21, 22), width=3)
    # header black band
    d.rounded_rectangle([34, 34, w - 34, 120], radius=12, fill=(22, 23, 24))
    d.rectangle([34, 94, w - 34, 120], fill=(22, 23, 24))
    # triangle
    tx, ty, ts = 150, 282, 142
    tri = [(tx, ty - ts), (tx + ts * 0.95, ty + ts * 0.72), (tx - ts * 0.95, ty + ts * 0.72)]
    d.polygon([(x + 6, y + 8) for x, y in tri], fill=(170, 128, 8))
    d.polygon(tri, fill=(242, 198, 40), outline=(20, 21, 22))
    d.line(tri + [tri[0]], fill=(20, 21, 22), width=15, joint="curve")
    if icon == "mech":
        # exclamation
        d.rounded_rectangle([tx - 15, ty - 82, tx + 15, ty + 28], radius=12, fill=(20, 21, 22))
        d.ellipse([tx - 18, ty + 48, tx + 18, ty + 84], fill=(20, 21, 22))
    elif icon == "electric":
        pts = [(tx + 22, ty - 86), (tx - 42, ty + 6), (tx - 2, ty + 6), (tx - 26, ty + 86), (tx + 50, ty - 24), (tx + 8, ty - 24)]
        d.polygon(pts, fill=(20, 21, 22))
    elif icon == "pinch":
        # hand between two plates
        d.rounded_rectangle([tx - 70, ty - 68, tx - 32, ty + 66], radius=6, fill=(20, 21, 22))
        d.rounded_rectangle([tx + 32, ty - 68, tx + 70, ty + 66], radius=6, fill=(20, 21, 22))
        d.rounded_rectangle([tx - 26, ty - 24, tx + 26, ty + 54], radius=14, fill=(20, 21, 22))
        d.line([(tx - 12, ty - 24), (tx - 12, ty - 58)], fill=(20, 21, 22), width=12)
        d.line([(tx + 4, ty - 24), (tx + 4, ty - 66)], fill=(20, 21, 22), width=12)
        d.line([(tx + 18, ty - 24), (tx + 18, ty - 56)], fill=(20, 21, 22), width=12)
    d.text((326, 168), title, font=font(74, "cn_bold"), fill=(20, 21, 22))
    d.text((328, 264), sub, font=font(31, "cn_bold"), fill=(20, 21, 22))
    d.text((330, 324), code, font=font(22, "mono"), fill=(30, 30, 30))
    d.text((w - 48, 77), "WARNING", font=font(42, "en_bold"), fill=rgb((242, 198, 40)))
    d.text((w - 48, 116), "安全警示  ·  HENGAN EHS", font=font(22, "cn_bold"), fill=(240, 240, 240), anchor="ra")
    # bottom text
    d.text((w // 2, h - 38), "未经授权禁止靠近运行设备  ·  KEEP CLEAR OF MOVING EQUIPMENT", font=font(21, "cn_bold"), fill=(20, 21, 22), anchor="mm")
    return img


def rgb(c):
    return c if len(c) == 3 else c[:3]


def make_warning_label(name, title, sub, icon, code, w=820, h=460):
    img = _warning_tile(w, h, title, sub, icon, code)
    save_jpg(add_fine_grain(img, 2.0, 410 + len(name)), name, 91)


def make_encoder_strip():
    W, H = 256, 2048
    img = Image.new("RGB", (W, H), (235, 236, 232))
    d = ImageDraw.Draw(img, "RGBA")
    d.rectangle([0, 0, W, 130], fill=(245, 196, 42))
    d.rectangle([0, H - 90, W, H], fill=(245, 196, 42))
    d.text((W / 2, 38), "POSITION", font=font(27, "en_bold"), fill=(25, 28, 30), anchor="mm")
    d.text((W / 2, 80), "位置编码条", font=font(29, "cn_bold"), fill=(25, 28, 30), anchor="mm")
    rng = random.Random(501)
    y = 150
    idx = 0
    while y < H - 170:
        # code block: thick/thin bars in a barcode-like ladder
        d.rectangle([20, y, 26, y + 52], fill=(22, 24, 26))
        d.rectangle([W - 26, y, W - 20, y + 52], fill=(22, 24, 26))
        for k in range(9):
            bw = rng.choice([3, 5, 8, 12])
            if rng.random() < 0.62:
                xx = 36 + k * 18 + rng.randint(0, 4)
                d.rectangle([xx, y + 4, xx + bw, y + 48], fill=(22, 24, 26))
        d.line([(20, y + 55), (W - 20, y + 55)], fill=(50, 52, 54), width=2)
        d.line([(0, y - 15), (30, y - 15)], fill=(20, 20, 20), width=4)
        d.text((W - 14, y + 64), f"{idx * 25:05d}", font=font(18, "mono"), fill=(35, 38, 40), anchor="ra")
        y += 94
        idx += 1
    save_jpg(add_fine_grain(img, 2.0, 502), "label_encoder.jpg", 91)


def make_plate(name, model, subtitle, spec_lines, serial, color="#1E2A33", accent="#F08A24", w=768, h=512, logo=True):
    img = Image.new("RGB", (w, h), hex_rgb(color))
    # subtle brushed background
    n = periodic_noise(512, 1.2, 600 + len(name), aniso=(0.05, 6.0))
    n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32) / 255
    arr = np.asarray(img).astype(np.float32) * (0.88 + 0.22 * n[..., None])
    img = Image.fromarray(np.uint8(np.clip(arr, 0, 255)), "RGB")
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle([14, 14, w - 14, h - 14], radius=20, outline=(196, 201, 204), width=5)
    d.rounded_rectangle([28, 28, w - 28, h - 28], radius=12, outline=(196, 201, 204, 100), width=2)
    # top brand band
    d.rectangle([28, 28, w - 28, 112], fill=rgba(accent))
    d.rounded_rectangle([44, 40, 122, 100], radius=9, fill=(250, 248, 240))
    draw_leaf(d, 72, 70, 46, 23, -42, rgba("#F08A24"))
    draw_leaf(d, 94, 70, 46, 23, 138, rgba("#D9A13C"))
    d.text((140, 39), "HENGAN", font=font(40, "en_bold"), fill=(24, 30, 34))
    d.text((142, 80), "恒安智能物流  ·  SMART LOGISTICS", font=font(18, "cn_bold"), fill=(24, 30, 34))
    d.text((w - 44, 50), "恒安纸业 · 重庆三期", font=font(24, "cn_bold"), fill=(24, 30, 34), anchor="ra")
    d.text((w - 44, 82), "CHONGQING PHASE III", font=font(16, "en_bold"), fill=(24, 30, 34), anchor="ra")
    # model & title
    d.text((48, 130), model, font=font(60, "en_bold"), fill=(245, 246, 244))
    d.text((50, 202), subtitle, font=font(26, "cn_bold"), fill=(240, 192, 96))
    d.line([(50, 248), (w - 50, 248)], fill=(190, 196, 200, 150), width=2)
    # spec grid (3 rows x 2 columns)
    yy = 264
    for i, (k, v) in enumerate(spec_lines[:6]):
        col = i % 2
        xx = 50 + col * 338
        y = yy + (i // 2) * 50
        d.text((xx, y), k, font=font(15, "cn"), fill=(166, 176, 182))
        d.text((xx, y + 19), v, font=font(21, "cn_bold" if any("\u4e00" <= c <= "\u9fff" for c in v) else "en_bold"), fill=(238, 240, 240))
    # serial + data matrix
    d.text((50, h - 66), "S/N", font=font(15, "mono"), fill=(160, 170, 176))
    d.text((88, h - 69), serial, font=font(21, "mono"), fill=(240, 240, 240))
    d.text((50, h - 34), "MADE FOR HENGAN CHONGQING PHASE III  ·  2026", font=font(14, "en"), fill=(160, 170, 176))
    draw_datamatrix(d, w - 122, h - 122, size=68, cell=6, seed=sum(map(ord, name)), fg=(232, 236, 238))
    d.rounded_rectangle([w - 50, 128, w - 32, 190], radius=5, fill=rgba(accent))
    save_jpg(add_fine_grain(img, 2.0, 610 + len(name)), name, 92)


def make_brand_wide():
    # dark applied brand band for masts / AGV sides, opaque background
    for name, bg, fg, sub, w, h, fs in [
        ("brand_mast.jpg", "#26323C", "#F5F6F4", "恒安纸业 · 重庆三期智能立体库", 1024, 256, 92),
        ("brand_agv.jpg", "#232D35", "#F5F6F4", "HENGAN  ·  恒安智能物流", 1024, 256, 102),
    ]:
        img = Image.new("RGB", (w, h), hex_rgb(bg))
        n = periodic_noise(512, 1.2, 620, aniso=(0.1, 5.0))
        n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32) / 255
        arr = np.asarray(img).astype(np.float32) * (0.9 + 0.18 * n[..., None])
        img = Image.fromarray(np.uint8(np.clip(arr, 0, 255)), "RGB")
        d = ImageDraw.Draw(img, "RGBA")
        d.rectangle([0, 0, 14, h], fill=rgba("#F08A24"))
        draw_logo(img, 42, 62, 1.35, light=True, compact=True)
        d.text((w - 36, 58), "HENGAN", font=font(fs, "en_bold"), fill=rgba(fg), anchor="ra")
        d.text((w - 36, 154), sub, font=font(31, "cn_bold"), fill=(212, 220, 225), anchor="ra")
        d.line([(42, h - 36), (w - 36, h - 36)], fill=(240, 138, 36, 190), width=4)
        save_jpg(img, name, 92)


def make_arm_marks():
    """Applied model lettering for the robot arm links (opaque applied plates)."""
    for name, bg, fg, stripe in [
        ("mark_arm_side.jpg", "#26323C", "#F4F5F2", "#F08A24"),
        ("mark_arm_orange.jpg", "#E78622", "#1E282F", "#1E282F"),
    ]:
        W, H = 1024, 256
        img = Image.new("RGB", (W, H), hex_rgb(bg))
        n = periodic_noise(512, 1.2, 631, aniso=(0.08, 5.0))
        n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((W, H), Image.Resampling.BICUBIC), dtype=np.float32) / 255
        arr = np.asarray(img).astype(np.float32) * (0.9 + 0.18 * n[..., None])
        img = Image.fromarray(np.uint8(np.clip(arr, 0, 255)), "RGB")
        d = ImageDraw.Draw(img, "RGBA")
        # diagonal speed stripe block
        for i in range(5):
            x = 20 + i * 16
            d.polygon([(x, 36), (x + 10, 36), (x - 22, 220), (x - 32, 220)], fill=rgba(stripe, 230))
        d.text((128, 34), "HA-410", font=font(132, "en_bold"), fill=rgba(fg))
        d.text((700, 58), "HENGAN", font=font(50, "en_bold"), fill=rgba(fg))
        d.text((700, 118), "ROBOTICS · CQ3", font=font(27, "en_bold"), fill=rgba(fg, 220))
        d.text((702, 164), "6-AXIS PALLETIZER", font=font(25, "en_bold"), fill=rgba(stripe if name.endswith("side.jpg") else fg, 235))
        d.line([(702, 208), (988, 208)], fill=rgba(stripe, 230), width=5)
        d.text((128, 196), "180 kg  ·  R 3100 mm  ·  IP65", font=font(25, "en_bold"), fill=rgba(fg, 200))
        save_jpg(img, name, 92)


def make_hmi_screen():
    W, H = 1280, 800
    img = Image.new("RGB", (W, H), (10, 20, 30))
    d = ImageDraw.Draw(img, "RGBA")
    # gradient background
    for y in range(H):
        t = y / H
        c = mix((8, 24, 38), (12, 34, 50), t)
        d.line([(0, y), (W, y)], fill=c)
    # header
    d.rectangle([0, 0, W, 86], fill=(9, 26, 40, 255))
    d.rectangle([0, 84, W, 88], fill=rgba("#F08A24"))
    draw_logo(img, 26, 13, 0.74, light=True, compact=True)
    d.text((360, 22), "恒安纸业 · 重庆三期智能立体库", font=font(31, "cn_bold"), fill=(238, 245, 250))
    d.text((362, 60), "WMS / WCS  DIGITAL TWIN CONSOLE", font=font(16, "en"), fill=(125, 170, 194))
    d.rounded_rectangle([W - 262, 23, W - 30, 65], radius=8, fill=(20, 54, 70), outline=(52, 140, 166), width=2)
    d.ellipse([W - 248, 37, W - 234, 51], fill=(70, 225, 150))
    d.text((W - 224, 44), "SYSTEM ONLINE  ·  自动运行", font=font(20, "cn_bold"), fill=(150, 230, 200), anchor="lm")
    # KPI cards
    cards = [
        ("今日入库", "1,286", "托", "+8.2%", "#48D4B0"),
        ("今日出库", "964", "托", "+5.4%", "#5EC8F2"),
        ("库位利用率", "78.4", "%", "+2.1%", "#F2B942"),
        ("在库设备", "12 / 12", "台", "全部在线", "#8EDB86"),
    ]
    for i, (label, val, unit, delta, col) in enumerate(cards):
        x = 28 + i * 309
        y = 112
        d.rounded_rectangle([x, y, x + 289, y + 138], radius=14, fill=(17, 38, 54, 245), outline=(40, 72, 94), width=2)
        d.rounded_rectangle([x, y + 18, x + 6, y + 120], radius=3, fill=rgba(col))
        d.text((x + 24, y + 18), label, font=font(22, "cn_bold"), fill=(162, 187, 203))
        d.text((x + 24, y + 48), val, font=font(53, "en_bold"), fill=(240, 246, 249))
        d.text((x + 28 + d.textlength(val, font=font(53, "en_bold")), y + 76), unit, font=font(22, "cn_bold"), fill=(160, 185, 200))
        d.text((x + 266, y + 28), delta, font=font(19, "cn_bold"), fill=rgba(col), anchor="ra")
    # left: rack heatmap
    d.rounded_rectangle([28, 272, 806, 776], radius=14, fill=(14, 32, 46, 245), outline=(36, 66, 86), width=2)
    d.text((48, 288), "A 巷道 · 货位热力", font=font(25, "cn_bold"), fill=(224, 235, 242))
    d.text((784, 292), "实时库存 / 48 列 × 12 层", font=font(18, "cn"), fill=(128, 166, 186), anchor="ra")
    rng = random.Random(700)
    cols, rows = 24, 10
    gx, gy = 54, 340
    cw, ch = 29, 32
    for r in range(rows):
        d.text((gx - 6, gy + r * ch + 12), f"{rows - r:02d}", font=font(13, "mono"), fill=(110, 140, 158), anchor="ra")
        for c in range(cols):
            v = rng.random()
            if v < 0.18:
                col = (30, 55, 70)
            elif v < 0.55:
                col = (26, 94, 112)
            elif v < 0.82:
                col = (40, 148, 160)
            elif v < 0.95:
                col = (240, 180, 56)
            else:
                col = (228, 118, 60)
            d.rounded_rectangle([gx + c * cw, gy + r * ch, gx + c * cw + cw - 5, gy + r * ch + ch - 6], radius=3, fill=col)
    # crane A/B markers
    for c, label, col in [(8, "SC-01", "#F08A24"), (19, "SC-02", "#67D9E8")]:
        d.rounded_rectangle([gx + c * cw - 4, gy - 8, gx + c * cw + cw, gy + rows * ch], radius=3, outline=rgba(col), width=3)
        d.rounded_rectangle([gx + c * cw - 10, gy - 32, gx + c * cw + 56, gy - 6], radius=5, fill=rgba(col))
        d.text((gx + c * cw + 23, gy - 19), label, font=font(15, "en_bold"), fill=(12, 24, 32), anchor="mm")
    # legend
    lx = 54
    for lab, col in [("空闲", (30, 55, 70)), ("低储位", (26, 94, 112)), ("适中", (40, 148, 160)), ("高储位", (240, 180, 56)), ("满/锁定", (228, 118, 60))]:
        d.rounded_rectangle([lx, 728, lx + 16, 744], radius=3, fill=col)
        d.text((lx + 24, 736), lab, font=font(16, "cn"), fill=(155, 180, 196), anchor="lm")
        lx += 96 if len(lab) > 2 else 82
    # right top: equipment list
    d.rounded_rectangle([826, 272, W - 28, 528], radius=14, fill=(14, 32, 46, 245), outline=(36, 66, 86), width=2)
    d.text((848, 288), "设备运行状态", font=font(25, "cn_bold"), fill=(224, 235, 242))
    equip = [("SC-03 双立柱堆垛机", "自动 · 任务中", "#4AD6A6"), ("SC-04 双立柱堆垛机", "自动 · 待命", "#4AD6A6"), ("AGV-L03 潜伏顶升", "充电中 · 86%", "#F2B942"), ("R-410 码垛机械臂", "循环作业 · J2", "#59C8F0")]
    for i, (nm, st, col) in enumerate(equip):
        y = 338 + i * 44
        d.ellipse([852, y + 8, 862, y + 18], fill=rgba(col))
        d.text((874, y), nm, font=font(20, "cn_bold"), fill=(214, 226, 234))
        d.text((W - 50, y), st, font=font(19, "cn"), fill=rgba(col), anchor="ra")
        if i < 3:
            d.line([(850, y + 33), (W - 48, y + 33)], fill=(32, 58, 76), width=1)
    # right bottom: bar chart
    d.rounded_rectangle([826, 544, W - 28, 776], radius=14, fill=(14, 32, 46, 245), outline=(36, 66, 86), width=2)
    d.text((848, 558), "近 8 小时出入库节拍", font=font(23, "cn_bold"), fill=(224, 235, 242))
    rng = random.Random(702)
    for i in range(12):
        x = 852 + i * 31
        h1 = 20 + rng.randint(0, 112)
        h2 = 18 + rng.randint(0, 86)
        d.rounded_rectangle([x, 726 - h1, x + 11, 726], radius=3, fill=(58, 167, 198))
        d.rounded_rectangle([x + 13, 726 - h2, x + 24, 726], radius=3, fill=(240, 138, 36))
    d.text((852, 744), "入库 IN", font=font(15, "cn"), fill=(94, 190, 216))
    d.text((922, 744), "出库 OUT", font=font(15, "cn"), fill=(240, 160, 78))
    d.text((W - 48, 744), "08:00 — 16:00", font=font(15, "mono"), fill=(120, 150, 168), anchor="ra")
    save_jpg(add_fine_grain(img, 1.2, 705), "hmi_screen.jpg", 92)


def make_agv_display():
    W, H = 512, 192
    img = Image.new("RGB", (W, H), (7, 20, 30))
    d = ImageDraw.Draw(img, "RGBA")
    d.rectangle([0, 0, W, 44], fill=(11, 30, 44))
    d.rectangle([0, 42, W, 45], fill=rgba("#F08A24"))
    d.text((16, 10), "HENGAN  |  AGV-L03", font=font(23, "en_bold"), fill=(225, 240, 248))
    d.ellipse([W - 90, 14, W - 76, 28], fill=(70, 225, 150))
    d.text((W - 66, 21), "READY", font=font(18, "en_bold"), fill=(120, 230, 190), anchor="lm")
    d.text((18, 62), "电量", font=font(22, "cn_bold"), fill=(130, 170, 190))
    d.rounded_rectangle([76, 68, 300, 92], radius=7, fill=(20, 46, 62), outline=(52, 100, 124), width=2)
    d.rounded_rectangle([80, 72, 270, 88], radius=5, fill=(65, 205, 160))
    d.text((312, 62), "86%", font=font(27, "en_bold"), fill=(110, 230, 190))
    d.text((18, 112), "任务", font=font(22, "cn_bold"), fill=(130, 170, 190))
    d.text((76, 112), "潜伏顶升  ·  待命区 B-12", font=font(23, "cn_bold"), fill=(230, 240, 245))
    d.text((18, 152), "载荷 0 kg   |   速度 0.0 m/s   |   网络 5G  -42 dBm", font=font(16, "cn"), fill=(140, 175, 195))
    save_jpg(img, "agv_display.jpg", 92)


def make_shipping_labels():
    for name, title, goods, code in [
        ("label_shipping_tissue.jpg", "抽纸成品 / FACIAL TISSUE", "云感柔肤 3层×100抽 × 6提", "HGN-TS-2603"),
        ("label_shipping_kraft.jpg", "牛皮纸品 / KRAFT PAPER", "本色牛皮纸卷 60g/m² × 12卷", "HGN-KR-2603"),
    ]:
        W, H = 560, 420
        img = Image.new("RGB", (W, H), (247, 246, 241))
        d = ImageDraw.Draw(img, "RGBA")
        d.rectangle([0, 0, W, 68], fill=(24, 35, 44))
        draw_logo(img, 16, 9, 0.55, light=True, compact=True)
        d.text((W - 18, 24), "恒安纸业 · 成品仓", font=font(22, "cn_bold"), fill=(240, 243, 245), anchor="ra")
        d.text((18, 86), "成品出库标签  ·  SHIPPING LABEL", font=font(25, "cn_bold"), fill=(28, 34, 38))
        d.line([(18, 122), (W - 18, 122)], fill=(30, 36, 40), width=2)
        rows = [("品名", goods), ("客户", "重庆三期 · 区域分拨中心"), ("库位", "A-03-06-02"), ("批次", "2026-03-18 / B03"), ("数量", "1 托 / 48 箱"), ("毛重", "742 kg")]
        for i, (k, v) in enumerate(rows):
            y = 136 + i * 31
            d.text((20, y), k, font=font(17, "cn_bold"), fill=(92, 98, 102))
            d.text((88, y), v, font=font(19, "cn_bold"), fill=(24, 30, 34))
        d.line([(18, 328), (W - 18, 328)], fill=(30, 36, 40), width=2)
        draw_barcode(d, 24, 340, 300, 48, seed=sum(map(ord, code)))
        d.text((22, 398), code, font=font(16, "mono"), fill=(30, 34, 38))
        draw_datamatrix(d, W - 118, 334, size=62, cell=7, seed=sum(map(ord, code)))
        d.text((W - 20, 398), "QC 03", font=font(16, "mono"), fill=(70, 76, 80), anchor="ra")
        save_jpg(add_fine_grain(img, 1.4, 801), name, 91)


def make_side_prints():
    """Carton end-face prints (used on the +/-X faces of cartons)."""
    # ---- tissue: white/blue carton end ----
    W = H = 640
    img = Image.new("RGB", (W, H), (246, 247, 244))
    d = ImageDraw.Draw(img, "RGBA")
    n = periodic_noise(512, 1.4, 821)
    n = np.asarray(Image.fromarray(np.uint8(n * 255), "L").resize((W, H), Image.Resampling.BICUBIC), dtype=np.float32) / 255
    arr = np.asarray(img).astype(np.float32) * (0.97 + 0.05 * n[..., None])
    img = Image.fromarray(np.uint8(np.clip(arr, 0, 255)), "RGB")
    d = ImageDraw.Draw(img, "RGBA")
    d.rectangle([0, 0, W, 108], fill=(28, 71, 96))
    draw_logo(img, 28, 22, 0.72, light=True, compact=True)
    d.text((W - 26, 38), "心相印 · 纸品", font=font(28, "cn_bold"), fill=(245, 247, 248), anchor="ra")
    d.text((W - 26, 76), "HENGAN CHONGQING", font=font(18, "en_bold"), fill=(188, 214, 228), anchor="ra")
    d.text((34, 132), "抽纸 · 软抽", font=font(52, "cn_bold"), fill=(24, 54, 74))
    d.text((36, 200), "FACIAL TISSUE", font=font(31, "en_bold"), fill=(32, 118, 158))
    for i, (name, col) in enumerate([("云感柔肤", "#2C9FD6"), ("茶语柔韧", "#C89A4A"), ("纯棉柔肤", "#D58C97"), ("清新柔韧", "#4EAD9A")]):
        y = 266 + i * 47
        d.rounded_rectangle([36, y, 52, y + 32], radius=4, fill=rgba(col))
        d.text((64, y + 15), name, font=font(26, "cn_bold"), fill=(36, 48, 58), anchor="lm")
        d.text((W - 34, y + 15), "3层×100抽", font=font(23, "cn_bold"), fill=(72, 84, 92), anchor="rm")
    # handling icons
    for i, sym in enumerate(["↑", "☂", "♻"]):
        x = 36 + i * 72
        d.rounded_rectangle([x, 470, x + 56, 540], radius=7, outline=(42, 62, 76), width=4)
        d.text((x + 28, 504), sym, font=font(34, "en_bold"), fill=(36, 52, 64), anchor="mm")
    draw_barcode(d, 276, 474, 190, 44, seed=832, fg=(25, 35, 44))
    d.text((276, 544), "HGN-TS-2603", font=font(18, "mono"), fill=(45, 55, 64))
    d.text((282, 576), "6包/提 × 6提/箱  毛重 9.6kg", font=font(19, "cn_bold"), fill=(50, 62, 72))
    d.rectangle([0, H - 26, W, H], fill=(28, 71, 96))
    save_jpg(add_fine_grain(img, 1.8, 833), "print_side_tissue.jpg", 92)
    # ---- kraft carton end ----
    W = H = 640
    base = _kraft_tile_base(640, 640, 840, tint="#BC8F5C")
    d = ImageDraw.Draw(base, "RGBA")
    ink = (48, 33, 21)
    d.rectangle([18, 18, W - 18, H - 18], outline=rgba(ink, 200), width=5)
    d.rectangle([30, 30, W - 30, H - 30], outline=rgba(ink, 110), width=2)
    d.text((40, 48), "HENGAN", font=font(82, "en_bold"), fill=rgba(ink))
    d.text((42, 140), "恒安纸业 · 牛皮纸品", font=font(34, "cn_bold"), fill=rgba(ink))
    d.rounded_rectangle([42, 196, 360, 246], radius=6, fill=rgba("#3F5B3A"))
    d.text((60, 221), "KRAFT PAPER · 重庆三期", font=font(23, "cn_bold"), fill=(242, 233, 214), anchor="lm")
    d.text((42, 284), "牛皮纸卷 / 牛皮包装纸", font=font(39, "cn_bold"), fill=rgba(ink))
    d.text((42, 344), "规格 60–120 g/m²  |  幅宽 900–1200 mm", font=font(22, "cn_bold"), fill=rgba(ink))
    d.text((42, 386), "防潮 · 防压 · 禁止倒置 · 防阳光直射", font=font(24, "cn_bold"), fill=rgba(ink))
    for i in range(3):
        x = 56 + i * 62
        d.line([(x, 520), (x, 442)], fill=rgba(ink), width=12)
        d.polygon([(x - 23, 457), (x, 418), (x + 23, 457)], fill=rgba(ink))
    d.text((260, 452), "此面向上", font=font(40, "cn_bold"), fill=rgba(ink))
    d.text((260, 506), "THIS SIDE UP", font=font(25, "en_bold"), fill=rgba(ink))
    d.text((42, 568), "LOT CQ3-KR-2603     GROSS 780 kg", font=font(19, "mono"), fill=rgba(ink))
    save_jpg(add_fine_grain(base, 1.8, 842), "print_side_kraft.jpg", 92)


def make_optional_extras():
    # small "quality / handling" labels for cartons & film
    W, H = 512, 256
    img = Image.new("RGB", (W, H), (245, 244, 238))
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle([6, 6, W - 6, H - 6], radius=14, outline=(38, 46, 54), width=5)
    d.text((24, 22), "搬运注意", font=font(40, "cn_bold"), fill=(30, 38, 46))
    d.text((26, 76), "HANDLE WITH CARE", font=font(24, "en_bold"), fill=(90, 100, 110))
    for i, (sym, lab) in enumerate([("↑↑", "向上"), ("☂", "防潮"), ("▣", "堆码")]):
        x = 34 + i * 156
        d.rounded_rectangle([x, 120, x + 132, 214], radius=10, outline=(34, 42, 50), width=4)
        d.text((x + 66, 154), sym, font=font(37, "en_bold"), fill=(30, 38, 46), anchor="mm")
        d.text((x + 66, 191), lab, font=font(21, "cn_bold"), fill=(52, 62, 72), anchor="mm")
    save_jpg(add_fine_grain(img, 1.6, 810), "label_handling.jpg", 91)


def make_pallet_atlases():
    """2x4 print atlases for the pallet loads: 4 fronts + 2 tops + 1 side print + 1 shipping label.
    Tile layout (1024x512 each, 2048x2048 atlas):  [front0 front1 / front2 front3 / top0 top1 / side shipping]
    Side print occupies the centre 512x512 of its tile; shipping label 640x480 centred in its tile.
    """
    for kind, atlas_src, side_src, label_src, out_name, bg in [
        ("tissue", "print_tissue_atlas.jpg", "print_side_tissue.jpg", "label_shipping_tissue.jpg", "atlas_tissue_2x4.jpg", (246, 247, 244)),
        ("kraft", "print_kraft_atlas.jpg", "print_side_kraft.jpg", "label_shipping_kraft.jpg", "atlas_kraft_2x4.jpg", (188, 143, 92)),
    ]:
        atlas = Image.new("RGB", (2048, 2048), bg)
        src = Image.open(OUT / atlas_src).convert("RGB")
        atlas.paste(src, (0, 0))
        side = Image.open(OUT / side_src).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
        tile_side = Image.new("RGB", (1024, 512), bg)
        tile_side.paste(side, (256, 0))
        atlas.paste(tile_side, (0, 1536))
        lab = Image.open(OUT / label_src).convert("RGB").copy()
        lab.thumbnail((680, 480), Image.Resampling.LANCZOS)
        tile_lab = Image.new("RGB", (1024, 512), bg)
        tile_lab.paste(lab, ((1024 - lab.width) // 2, (512 - lab.height) // 2))
        atlas.paste(tile_lab, (1024, 1536))
        save_jpg(add_fine_grain(atlas, 1.8, 860 + len(kind)), out_name, 92)


def make_crane_label_atlas():
    """Single 2048x2048 atlas for every applied label on the stacker cranes.
    Layout must match build_lib.CRANE_LABEL_RECTS."""
    W = H = 2048
    bg = (38, 50, 60)
    atlas = Image.new("RGB", (W, H), bg)

    def put(fname, x, y, w=None, h=None):
        im = Image.open(OUT / fname).convert("RGB")
        if w and h:
            im = im.resize((w, h), Image.Resampling.LANCZOS)
        atlas.paste(im, (x, y))
        return im.size

    put("plate_crane_single.jpg", 0, 0, 768, 512)
    put("plate_crane_dual.jpg", 768, 0, 768, 512)
    put("brand_mast.jpg", 0, 512, 1024, 256)
    put("brand_agv.jpg", 1024, 512, 1024, 256)
    put("label_encoder.jpg", 0, 768, 256, 1280)
    put("label_warning_mech.jpg", 280, 768, 720, 404)
    put("label_warning_electric.jpg", 280, 1190, 720, 404)
    put("label_warning_pinch.jpg", 280, 1612, 720, 404)
    put("label_handling.jpg", 1024, 768, 512, 256)
    # a few spare slots: small ID/serial text strip for future use
    d = ImageDraw.Draw(atlas, "RGBA")
    d.rectangle([1024, 1088, 2000, 1336], fill=(29, 39, 48))
    d.rectangle([1024, 1088, 1040, 1336], fill=rgba("#F08A24"))
    d.text((1068, 1110), "HENGAN · SC SERIES", font=font(42, "en_bold"), fill=(238, 242, 244))
    d.text((1070, 1176), "CQ3  |  AUTOMATED STORAGE & RETRIEVAL", font=font(24, "en_bold"), fill=(158, 180, 192))
    d.text((1070, 1222), "恒安纸业重庆三期智能立体库", font=font(30, "cn_bold"), fill=(216, 224, 230))
    d.text((1070, 1278), "SC-01 / SC-03  ·  MAST CENTER ORIGIN  ·  +X TRAVEL", font=font(20, "mono"), fill=(140, 164, 178))
    save_jpg(add_fine_grain(atlas, 1.6, 880), "crane_label_atlas.jpg", 92)


# ----------------------------------------------------------------------------
def main():
    print("Generating HENGAN asset textures in", OUT)
    make_paint("paint_graphite.jpg", "#2B353F", 1, roughness=0.45, dirt=0.8, scratch=0.7)
    make_paint("paint_orange.jpg", "#E4700B", 2, scratch=0.6)
    make_paint("paint_yellow.jpg", "#F0AA10", 3, scratch=0.6)
    make_paint("paint_lightgray.jpg", "#B9C0C4", 4, scratch=0.4)
    make_paint("paint_arm.jpg", "#E9970C", 5, scratch=0.7)
    make_paint("paint_teal.jpg", "#1F6679", 6, scratch=0.35, dirt=0.4)
    make_paint("metal_dark.jpg", "#434B53", 9, scratch=0.55, dirt=0.5)
    make_metal_brushed()
    make_metal_galvanized()
    make_deck_plate()
    make_rubber()
    make_wood()
    make_cardboard()
    make_film()
    make_paper_roll()
    make_tissue_atlas()
    make_kraft_atlas()
    make_roll_art()
    make_kraft_wrap()
    make_chevron()
    make_warning_label("label_warning_mech.jpg", "警告", "当心机械伤害 · 禁止靠近", "mech", "EHS-W-001")
    make_warning_label("label_warning_electric.jpg", "警告", "当心触电 · 维护前断电", "electric", "EHS-W-002")
    make_warning_label("label_warning_pinch.jpg", "警告", "当心夹手 · 货叉运行区", "pinch", "EHS-W-003")
    make_encoder_strip()
    make_plate("plate_crane_single.jpg", "SC-01", "单立柱巷道堆垛机  ·  SINGLE-MAST STACKER", [
        ("额定载荷", "1,500 kg"), ("最大起升", "19.5 m"),
        ("行走速度", "0—160 m/min"), ("起升速度", "0—45 m/min"),
        ("货叉行程", "±1.6 m"), ("防护等级", "IP54"),
    ], "HGN-CQ3-SC01-2026-017")
    make_plate("plate_crane_dual.jpg", "SC-03", "双立柱巷道堆垛机  ·  DUAL-MAST STACKER", [
        ("额定载荷", "1,800 kg"), ("最大起升", "19.5 m"),
        ("行走速度", "0—180 m/min"), ("起升速度", "0—50 m/min"),
        ("货叉行程", "±1.6 m"), ("防护等级", "IP54"),
    ], "HGN-CQ3-SC03-2026-019", accent="#E78622")
    make_plate("plate_arm.jpg", "HA-410", "六轴码垛机械臂  ·  6-AXIS PALLETIZING ROBOT", [
        ("额定负载", "180 kg"), ("最大臂展", "3.10 m"),
        ("重复定位", "±0.15 mm"), ("本体重量", "1,180 kg"),
        ("关节数", "6 + 快换"), ("防护等级", "IP65"),
    ], "HGN-CQ3-R410-2026-004")
    make_plate("plate_agv_lift.jpg", "AGV-L03", "潜伏顶升式 AGV  ·  LATENT LIFTING AGV", [
        ("额定载荷", "1,000 kg"), ("顶升行程", "60 mm"),
        ("外形尺寸", "1350 × 950 × 550 mm"), ("行走速度", "0—1.2 m/s"),
        ("导航方式", "SLAM 激光 + 二维码"), ("电池", "48V / 60Ah 磷酸铁锂"),
    ], "HGN-CQ3-AGVL03-2026-012", accent="#F08A24")
    make_plate("plate_agv_mover.jpg", "AGV-M07", "辊筒托盘搬运 AGV  ·  ROLLER PALLET MOVER", [
        ("额定载荷", "1,500 kg"), ("辊筒线速", "0—0.35 m/s"),
        ("外形尺寸", "1800 × 1200 × 550 mm"), ("行走速度", "0—1.5 m/s"),
        ("导航方式", "SLAM 激光 + 二维码"), ("电池", "48V / 80Ah 磷酸铁锂"),
    ], "HGN-CQ3-AGVM07-2026-021", accent="#F08A24")
    make_plate("plate_cabinet.jpg", "CP-03", "智能立库现场控制柜  ·  LOCAL CONTROL CABINET", [
        ("额定电压", "AC 400V  3P+N+PE"), ("防护等级", "IP55"),
        ("控制核心", "S7-1500 / 工业交换机"), ("外形尺寸", "1000 × 500 × 2000 mm"),
        ("冷却方式", "强制风冷 + 过滤网"), ("执行标准", "GB/T 7251.1"),
    ], "HGN-CQ3-CP03-2026-008", accent="#F08A24")
    make_brand_wide()
    make_arm_marks()
    make_hmi_screen()
    make_agv_display()
    make_shipping_labels()
    make_side_prints()
    make_pallet_atlases()
    make_crane_label_atlas()
    make_optional_extras()
    # rough-map companions for metals (generic tileable)
    n = periodic_noise(512, 1.8, 901, aniso=(0.4, 4.0))
    r = np.clip(0.26 + 0.34 * n + 0.08 * periodic_noise(512, 0.5, 902), 0, 1)
    save_jpg(Image.fromarray(np.uint8(r * 255), "L").convert("RGB"), "metal_roughness.jpg", 86)
    print("Done.")


if __name__ == "__main__":
    main()
