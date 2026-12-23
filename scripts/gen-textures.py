"""Generate tileable PBR / decal textures for the Heng'an digital twin.

Run with bundled python (numpy + Pillow):
  python scripts/gen-textures.py
Outputs -> public/textures/
"""
from __future__ import annotations

import math
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "textures"
OUT.mkdir(parents=True, exist_ok=True)
RNG = np.random.default_rng(20261222)


def spectral_noise(size: int, beta: float = 1.8, seed: int | None = None) -> np.ndarray:
    """Tileable 1/f noise in [0, 1]."""
    rng = np.random.default_rng(seed) if seed is not None else RNG
    fy = np.fft.fftfreq(size)[:, None]
    fx = np.fft.fftfreq(size)[None, :]
    f = np.sqrt(fx * fx + fy * fy)
    f[0, 0] = 1.0
    spectrum = (rng.normal(size=(size, size)) + 1j * rng.normal(size=(size, size))) / (f ** beta)
    spectrum[0, 0] = 0
    img = np.fft.ifft2(spectrum).real
    img -= img.min()
    img /= img.max() + 1e-9
    return img


def normalize(a: np.ndarray) -> np.ndarray:
    return (a - a.min()) / (a.max() - a.min() + 1e-9)


def height_to_normal(height: np.ndarray, strength: float = 4.0) -> np.ndarray:
    # periodic finite differences (tileable)
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    nx = -dx * strength
    ny = -dy * strength
    nz = np.ones_like(height)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / length, ny / length, nz / length], axis=-1)


def save_rgb(arr: np.ndarray, name: str, quality: int = 92) -> None:
    arr = np.clip(arr, 0, 1)
    img = Image.fromarray((arr * 255).astype(np.uint8), "RGB")
    if name.endswith(".jpg"):
        img.save(OUT / name, quality=quality, subsampling=1)
    else:
        img.save(OUT / name)
    print("wrote", name, img.size)


# --------------------------------------------------------------------------
# 1. Polished concrete floor (tileable, 1024px = 8m)
# --------------------------------------------------------------------------
S = 1024
n_big = spectral_noise(S, 2.4, 11)
n_mid = spectral_noise(S, 1.5, 12)
n_fine = spectral_noise(S, 0.55, 13)
n_stain = spectral_noise(S, 3.0, 14)
n_agg = spectral_noise(S, 0.15, 15)

# aggregate speckles (tileable because based on noise)
agg = np.clip((n_agg - 0.68) * 3.6, 0, 1) * (0.5 + 0.5 * n_fine)
agg_dark = np.clip((0.32 - n_agg) * 3.6, 0, 1) * 0.5

base = 0.505 + (n_big - 0.5) * 0.085 + (n_mid - 0.5) * 0.05 + (n_fine - 0.5) * 0.035
base += agg * 0.11 - agg_dark * 0.09
# subtle warm staining
stain = np.clip((n_stain - 0.56) * 2.0, 0, 1) * 0.09
base -= stain

albedo = np.stack(
    [
        base * 1.005 + 0.012,
        base * 0.985 + 0.006,
        base * 0.945,
    ],
    axis=-1,
)
save_rgb(albedo, "concrete_albedo.jpg")

rough = 0.37 + (n_big - 0.5) * 0.16 + (n_mid - 0.5) * 0.12 + agg * 0.08 - stain * 0.2
rough = np.clip(rough, 0.22, 0.68)
save_rgb(np.stack([rough, rough, rough], axis=-1), "concrete_rough.jpg", 90)

# height: fine pores + shallow trowel waves
height = n_big * 0.55 + n_mid * 0.28 + n_fine * 0.12 + agg * 0.05
normal = height_to_normal(height, 7.0)
save_rgb(normal * 0.5 + 0.5, "concrete_normal.jpg", 95)

print("floor textures done")

# --------------------------------------------------------------------------
# 2. Conveyor slat / roller belt (repeats along U)
# --------------------------------------------------------------------------
W, H = 512, 64
x = np.linspace(0, 1, W, endpoint=False)[None, :]
y = np.linspace(0, 1, H, endpoint=False)[:, None]
# chain slats: 8 repeating waves
slat = (np.sin(x * math.tau * 8) > 0.25).astype(float)
edge = np.abs(np.sin(x * math.tau * 8))
belt_val = 0.10 + 0.08 * edge + 0.02 * np.sin(y * math.tau * 3) + 0.22 * slat * 0.35
# highlight on each slat
hi = np.clip(1 - np.abs(np.sin(x * math.tau * 8 + 0.55)) * 5, 0, 1) * 0.15
belt_val = belt_val + hi
belt = np.stack([belt_val * 0.95, belt_val * 0.98, belt_val * 1.08], axis=-1)
save_rgb(belt, "belt_albedo.jpg", 92)
save_rgb(np.stack([slat * 0.6 + 0.3] * 3, axis=-1), "belt_rough.jpg", 88)

# metal rough speckle for painted steel
mh = spectral_noise(512, 1.8, 21)
mrough = np.clip(0.42 + (mh - 0.5) * 0.22, 0.15, 0.8)
save_rgb(np.stack([mrough] * 3, axis=-1), "metal_rough.jpg", 90)
mn = height_to_normal(spectral_noise(512, 1.0, 22), 1.25)
save_rgb(mn * 0.5 + 0.5, "metal_normal.jpg", 92)

# --------------------------------------------------------------------------
# 3. Safety fence mesh (alpha cutout), tileable
# --------------------------------------------------------------------------
F = 256
img = Image.new("RGBA", (F, F), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
step = 32
for i in range(-F, F * 2, step):
    d.line([(i, 0), (i + F, F)], fill=(231, 183, 56, 255), width=4)
    d.line([(i + F, 0), (i, F)], fill=(205, 157, 38, 255), width=4)
# frame border
d.rectangle([0, 0, F - 1, F - 1], outline=(240, 190, 60, 255), width=8)
img = img.filter(ImageFilter.GaussianBlur(0.35))
img.save(OUT / "fence_mesh.png")
print("wrote fence_mesh.png")

# --------------------------------------------------------------------------
# 4. Hazard stripe decal
# --------------------------------------------------------------------------
HW, HH = 512, 64
img = Image.new("RGB", (HW, HH), (236, 178, 42))
d = ImageDraw.Draw(img)
for i in range(-HH, HW + HH, 56):
    d.polygon([(i, 0), (i + 28, 0), (i + 28 + HH, HH), (i + HH, HH)], fill=(24, 26, 29))
img.save(OUT / "hazard_stripes.jpg", quality=92)
print("wrote hazard_stripes.jpg")

# --------------------------------------------------------------------------
# 5. Carton / product print textures (for conveyor cartons & extra loads)
# --------------------------------------------------------------------------
FONT_B = r"C:\Windows\Fonts\bahnschrift.ttf"
FONT_C = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_S = r"C:\Windows\Fonts\consola.ttf"

def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()

def box_texture(name: str, base, accent, title, sub, dark=False):
    T = 512
    base_im = Image.new("RGB", (T, T), base)
    # paper fibers
    n = spectral_noise(T, 1.2, 42 if not dark else 43)
    arr = np.array(base_im).astype(np.float32)
    # slight multiply with paper grain
    arr *= (0.92 + 0.12 * n[..., None])
    base_im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(base_im)
    ink = (34, 54, 92) if not dark else (245, 238, 220)
    ink2 = accent
    # brand band
    d.rectangle([0, 40, T, 172], fill=ink2)
    d.text((42, 64), title, font=font(FONT_B, 76), fill=(250, 248, 242), stroke_width=0)
    d.text((44, 146), sub, font=font(FONT_B, 18), fill=(250, 248, 242))
    # product graphic: soft wavy ribbon / paper sheet
    for k in range(4):
        y0 = 230 + k * 34
        pts = [(40 + i * 6, y0 + 26 * math.sin(i / 20 + k * 0.8)) for i in range(0, 72)]
        d.line(pts, fill=(ink[0] + k * 10, ink[1] + k * 10, ink[2] + k * 12), width=10)
    d.text((42, 392), "HENGAN", font=font(FONT_B, 34), fill=ink)
    d.text((206, 398), "恒安纸业 · 重庆三期", font=font(FONT_C, 20), fill=ink)
    d.text((42, 446), "纸品 / 成品箱", font=font(FONT_C, 18), fill=ink)
    # barcode
    bx = 356
    rr = np.random.default_rng(44 if not dark else 45)
    for i in range(44):
        w = int(rr.integers(1, 4))
        if i % 2 == 0:
            d.rectangle([bx, 430, bx + w, 478], fill=(18, 22, 28))
        bx += w + 2
    # corner marks
    for (cx, cy) in [(20, 20), (T - 20, 20), (20, T - 20), (T - 20, T - 20)]:
        d.rectangle([cx - 10, cy - 10, cx + 10, cy + 10], outline=ink, width=2)
    base_im.save(OUT / name, quality=94)
    print("wrote", name)

box_texture("box_tissue_blue.jpg", (240, 238, 230), (26, 86, 156), "HENGAN", "TISSUE  ·  奢柔系列")
box_texture("box_tissue_gold.jpg", (243, 238, 224), (168, 117, 37), "HENGAN", "TISSUE  ·  金装系列")
box_texture("box_kraft.jpg", (186, 146, 99), (72, 49, 30), "HENGAN", "PAPER  ·  牛皮纸箱")

# --------------------------------------------------------------------------
# 6. Perforated / mesh decking and grating alpha (for mezzanine steel decks)
# --------------------------------------------------------------------------
G = 256
img = Image.new("RGBA", (G, G), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# solid ribs every 32px
for i in range(0, G, 32):
    d.rectangle([i, 0, i + 10, G], fill=(92, 99, 108, 255))
    d.rectangle([0, i + 12, G, i + 18], fill=(74, 80, 88, 255))
img.save(OUT / "grating.png")
print("wrote grating.png")

# --------------------------------------------------------------------------
# 7. Subtle wall ribbed metal panel (tileable)
# --------------------------------------------------------------------------
W2, H2 = 512, 512
xs = np.linspace(0, 1, W2, endpoint=False)[None, :]
ys = np.linspace(0, 1, H2, endpoint=False)[:, None]
rib = 0.72 + 0.18 * np.sin(xs * math.tau * 16) ** 2 + 0.06 * spectral_noise(512, 1.6, 51)
rib = np.repeat(rib, H2, axis=0) if rib.shape[0] == 1 else rib
arr = np.stack([rib * 0.48, rib * 0.51, rib * 0.56], axis=-1)
save_rgb(arr, "wall_panel.jpg")

print("textures complete ->", OUT)
