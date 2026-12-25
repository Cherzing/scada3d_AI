"""现场双链输送机（Murata 型）专用贴图：蓝色花纹钢板台面。

台面取自现场照片：喷蓝色防锈漆的花纹钢板，菱形防滑纹在斜向高光下清晰可见，
表面有磨损与油污。贴图做成 1024² = 1.0 m × 1.0 m 可平铺。

跑法（自带 numpy + Pillow 的 runtime python）：
  python scripts/gen-conveyor-textures.py
输出 -> public/textures/conv_deck.jpg / _normal.jpg / _rough.jpg
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "textures"
OUT.mkdir(parents=True, exist_ok=True)
RNG = np.random.default_rng(20261224)

N = 1024  # 1 m


def spectral_noise(size: int, beta: float = 1.8, seed: int | None = None) -> np.ndarray:
    rng = np.random.default_rng(seed) if seed is not None else RNG
    fy = np.fft.fftfreq(size)[:, None]
    fx = np.fft.fftfreq(size)[None, :]
    f = np.sqrt(fx * fx + fy * fy)
    f[0, 0] = 1.0
    spec = (rng.normal(size=(size, size)) + 1j * rng.normal(size=(size, size))) / (f ** beta)
    spec[0, 0] = 0
    img = np.fft.ifft2(spec).real
    img -= img.min()
    img /= img.max() + 1e-9
    return img


def save_rgb(arr: np.ndarray, name: str, quality: int = 94) -> None:
    arr = np.clip(arr, 0, 1)
    Image.fromarray((arr * 255).astype(np.uint8), "RGB").save(OUT / name, quality=quality, subsampling=1)
    print("wrote", name)


def height_to_normal(height: np.ndarray, strength: float = 2.0) -> np.ndarray:
    # 周期差分（可平铺）
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    nx = -dx * strength
    ny = -dy * strength
    nz = np.ones_like(height)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / ln, ny / ln, nz / ln], axis=-1)


# --------------------------------------------------------------------------
# 菱形花纹：45° 网格上交替排列的短条纹（同欧美花纹钢板轧制纹）
# 网格周期 p 取 N/(√2·n) 以便按 x/y 方向严格可平铺
# --------------------------------------------------------------------------
def diamond_tread(size: int = N, cells: int = 17) -> np.ndarray:
    """45° 网格上交替横/竖长条纹，条纹沿所在格的 u/v 轴延伸。"""
    p = size / (math.sqrt(2.0) * cells)
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    u = (x + y) / math.sqrt(2.0) / p
    v = (x - y) / math.sqrt(2.0) / p
    iu = np.floor(u)
    iv = np.floor(v)
    a = u - iu - 0.5
    b = v - iv - 0.5
    parity = ((iu + iv) % 2).astype(np.int16)

    half_len, half_w = 0.46, 0.115
    # 两端收尖的长椭圆条：沿 u 的长条在 v 方向窄、u 方向长
    bar_u = np.clip(1.0 - (a / half_len) ** 2, 0, 1) ** 0.34 * np.clip(1.0 - (b / half_w) ** 2, 0, 1) ** 0.24
    bar_v = np.clip(1.0 - (b / half_len) ** 2, 0, 1) ** 0.34 * np.clip(1.0 - (a / half_w) ** 2, 0, 1) ** 0.24
    h = np.where(parity == 0, bar_u, bar_v)
    return np.clip(h, 0.0, 1.0)


tread = diamond_tread()
# 轧制纹顶部略平、根部圆滑
tread = np.clip(tread, 0, 1) ** 0.55

# --------------------------------------------------------------------------
# 1) 台面：蓝色漆 + 花纹 + 磨损/油污
# --------------------------------------------------------------------------
blotch = spectral_noise(N, 2.6, 71)      # 大块漆面不匀
scratch_n = spectral_noise(N, 0.35, 72)  # 细划痕
wear = spectral_noise(N, 1.6, 73)
oil = np.clip((spectral_noise(N, 2.2, 74) - 0.62) * 2.8, 0, 1)

base_rgb = np.array([0.058, 0.175, 0.315], dtype=np.float32)   # 目标反射色 #0F2D50 左右
tone = 0.92 + 0.16 * blotch
# 花纹凸起受光更亮，凹槽更暗并积灰
shade = 0.88 + 0.18 * tread
albedo = base_rgb[None, None, :] * (tone * shade)[..., None]
# 细划痕：随机短亮线（漆面被托盘磨出的金属底色）
sc = np.clip((scratch_n - 0.80) * 6.0, 0, 1) * (0.35 + 0.4 * wear)
albedo = albedo * (1 - sc[..., None] * 0.45) + sc[..., None] * np.array([0.42, 0.45, 0.47])
# 油污/水渍：压暗并偏冷
albedo = albedo * (1 - (oil * 0.18)[..., None])
albedo = albedo * (0.94 + 0.10 * wear[..., None])
save_rgb(albedo, "conv_deck.jpg")

# --------------------------------------------------------------------------
# 2) 法线：花纹高度 + 轻微钢板起伏
# --------------------------------------------------------------------------
height = tread * 1.0 + (spectral_noise(N, 2.0, 75) - 0.5) * 0.06
normal = height_to_normal(height, 2.6)
save_rgb(normal * 0.5 + 0.5, "conv_deck_normal.jpg")

# --------------------------------------------------------------------------
# 3) 粗糙度：three 里 roughnessMap 会与 material.roughness 相乘，
#    所以这里给的是"接近 1 的乘数"，基准必须留在 0.85 以上，
#    否则乘积落到 0.3 以下，近景会像抛光镀锌板一样发白。
# --------------------------------------------------------------------------
rough = 0.92 - 0.09 * tread + 0.05 * (blotch - 0.5) - 0.12 * oil + 0.04 * (wear - 0.5)
rough = np.clip(rough, 0.66, 1.0)
save_rgb(np.stack([rough] * 3, axis=-1), "conv_deck_rough.jpg", 90)

print("conveyor textures ->", OUT)
