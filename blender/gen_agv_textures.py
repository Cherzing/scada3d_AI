"""Procedural PBR-support textures and small decals for the three site AGVs.

Run with the DSH runtime Python (Pillow + numpy):
    python blender/gen_agv_textures.py

All artwork is original and generated from noise / basic vector drawing.  The
reference photos and CAD are used only for proportions and colour guidance.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
TEX = ROOT / "textures"
TEX.mkdir(exist_ok=True)
RNG = np.random.default_rng(20261223)
FONT_DIR = Path(r"C:\Windows\Fonts")


def font(name, size):
    for n in (name, "bahnschrift.ttf", "arialbd.ttf", "msyhbd.ttc"):
        p = FONT_DIR / n
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size)
            except Exception:
                pass
    return ImageFont.load_default()


def value_noise(h, w, cells, seed):
    rng = np.random.default_rng(seed)
    g = rng.random((cells, cells)).astype(np.float32)
    im = Image.fromarray((g * 255).astype(np.uint8)).resize((w, h), Image.Resampling.BICUBIC)
    return np.asarray(im, dtype=np.float32) / 255.0


def fbm(h, w, octaves=5, base=4, seed=1):
    out = np.zeros((h, w), np.float32)
    amp = 1.0
    total = 0.0
    for i in range(octaves):
        out += value_noise(h, w, base * (2 ** i), seed + i * 17) * amp
        total += amp
        amp *= 0.52
    return out / total


def save_noise_tex(name, base_rgb, amp=6.0, scratches=0, sheen=0.0, seed=1, size=512, fine=0):
    w = h = size
    n = fbm(h, w, 5, 4, seed)
    fine_n = RNG.normal(0.0, 1.0, (h, w)).astype(np.float32)
    if fine:
        fine_n = np.asarray(Image.fromarray(((fine_n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(fine)), dtype=np.float32) / 255.0 - 0.5
    arr = np.zeros((h, w, 3), np.float32)
    for c in range(3):
        arr[..., c] = base_rgb[c] + (n - 0.5) * amp + fine_n * (2.0 if fine else 1.5)
        if sheen:
            arr[..., c] += (np.asarray(Image.fromarray((n * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(22)), dtype=np.float32) / 255.0 - 0.5) * sheen
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    if scratches:
        d = ImageDraw.Draw(im, "RGBA")
        r2 = np.random.default_rng(seed + 99)
        for _ in range(scratches):
            x = int(r2.integers(0, w)); y = int(r2.integers(0, h))
            ln = int(r2.integers(10, 150)); ang = r2.normal(0.0, 0.18)
            x2 = int(x + ln * math.cos(ang)); y2 = int(y + ln * math.sin(ang))
            col = (232, 238, 246, int(r2.integers(12, 48))) if base_rgb[0] < 100 else (112, 118, 125, int(r2.integers(10, 35)))
            d.line([(x, y), (x2, y2)], fill=col, width=1)
    im.save(TEX / name, quality=92, subsampling=0)
    print("WROTE", name)


def normal_from_height(name, height, strength=2.0):
    """height: 2-D float array. Writes a tangent-space OpenGL (+Y up) normal map."""
    gy, gx = np.gradient(height.astype(np.float32))
    nx = -gx * strength
    ny = gy * strength
    nz = np.ones_like(nx)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    arr = np.stack([(nx / l * 0.5 + 0.5) * 255, (ny / l * 0.5 + 0.5) * 255, (nz / l * 0.5 + 0.5) * 255], axis=-1).clip(0, 255).astype(np.uint8)
    Image.fromarray(arr, "RGB").save(TEX / name, quality=94, subsampling=0)
    print("WROTE", name)


def tex_paint():
    # Site colours sampled from the supplied stills/video: saturated cobalt blue
    # with a satin finish, warm pearl white, soft charcoal powder coat.
    save_noise_tex("agv_blue_paint.jpg", (9, 34, 148), amp=5.5, scratches=45, sheen=5, seed=11, fine=0)
    save_noise_tex("agv_blue_deep.jpg", (6, 20, 87), amp=3.5, scratches=24, seed=22)
    save_noise_tex("agv_pearl_white.jpg", (228, 229, 230), amp=2.8, scratches=22, sheen=4, seed=33, fine=0)
    save_noise_tex("agv_graphite.jpg", (35, 38, 43), amp=4.5, scratches=20, seed=44)
    save_noise_tex("agv_rubber.jpg", (13, 14, 16), amp=3.0, scratches=0, seed=55, fine=0.7)
    # brushed aluminium: strong anisotropy along U
    h = w = 512
    base = RNG.normal(0, 1, (1, w)).astype(np.float32) * 10 + RNG.normal(0, 1, (h, w)).astype(np.float32) * 3
    long = np.asarray(Image.fromarray(((RNG.random((h, w)) * 255).astype(np.uint8))).filter(ImageFilter.GaussianBlur(0.7)), dtype=np.float32)
    arr = np.zeros((h, w, 3), np.float32)
    for c, v in enumerate((176, 179, 183)):
        arr[..., c] = v + base + (long - np.mean(long)) * 0.10
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").save(TEX / "agv_aluminum.jpg", quality=93, subsampling=0)
    print("WROTE agv_aluminum.jpg")
    # micro-grain anti-slip deck texture + normal map
    grain = fbm(512, 512, 4, 32, 77)
    dots = RNG.random((512, 512)).astype(np.float32)
    dots = np.asarray(Image.fromarray((dots * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.55)), dtype=np.float32) / 255.0
    hgt = (grain - 0.5) * 0.28 + (dots - 0.5) * 0.62
    base = np.zeros((512, 512, 3), np.float32)
    for c, v in enumerate((15, 17, 20)):
        base[..., c] = v + (grain - 0.5) * 3 + (dots - 0.5) * 4
    Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB").save(TEX / "agv_deck.jpg", quality=93, subsampling=0)
    normal_from_height("agv_deck_normal.jpg", hgt, 2.6)
    print("WROTE agv_deck.jpg")

    # tyre tread normal map: circumferential ribs + alternating shoulder lugs
    h = w = 512
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    rib = 0.5 + 0.5 * np.sin(xx / w * 2 * np.pi * 26)
    lug = 0.5 + 0.5 * np.sin(yy / h * 2 * np.pi * 4 + (np.floor(xx / (w / 26)) % 2) * math.pi)
    height = rib * 0.45 + lug * 0.55
    height = np.asarray(Image.fromarray(((height - height.min()) / (np.ptp(height) + 1e-6) * 255).astype(np.uint8))
                        .filter(ImageFilter.GaussianBlur(0.8)), dtype=np.float32) / 255.0
    normal_from_height("agv_tyre_normal.jpg", height, 4.0)


def text_center(d, xy, text, fnt, fill):
    box = d.textbbox((0, 0), text, font=fnt)
    d.text((xy[0] - (box[2] - box[0]) / 2, xy[1] - (box[3] - box[1]) / 2 - box[1]), text, font=fnt, fill=fill)


def tex_hmi():
    w, h = 640, 432
    im = Image.new("RGB", (w, h), "#eef2f5")
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, w, 66], fill="#0a2357")
    d.rectangle([0, 0, w, 5], fill="#38d868")
    d.text((24, 17), "AGV  E10TH", font=font("bahnschrift.ttf", 28), fill="#f1f7ff")
    d.text((w - 210, 23), "LINK  ONLINE", font=font("bahnschrift.ttf", 18), fill="#55e786")
    # units card
    d.rounded_rectangle([22, 88, 242, 252], radius=12, fill="#ffffff", outline="#c5d1df", width=2)
    d.text((40, 102), "BATTERY", font=font("bahnschrift.ttf", 17), fill="#576b84")
    d.text((40, 130), "78%", font=font("bahnschrift.ttf", 58), fill="#0b2b79")
    d.rounded_rectangle([40, 214, 222, 228], radius=7, fill="#d7e0ea")
    d.rounded_rectangle([40, 214, 182, 228], radius=7, fill="#22c565")
    # status cards
    d.rounded_rectangle([262, 88, 618, 164], radius=12, fill="#0d3da2")
    d.text((282, 101), "MISSION", font=font("bahnschrift.ttf", 16), fill="#b9d0ff")
    d.text((282, 124), "AUTO  ·  RUNNING", font=font("bahnschrift.ttf", 24), fill="#ffffff")
    d.rounded_rectangle([262, 178, 618, 252], radius=12, fill="#ffffff", outline="#c5d1df", width=2)
    d.text((282, 190), "CARGO", font=font("bahnschrift.ttf", 16), fill="#576b84")
    d.text((282, 213), "PALLET  OK", font=font("bahnschrift.ttf", 24), fill="#18293f")
    # soft keys
    for i, (lab, col) in enumerate(((("MOVE", "#1d57c8"), ("LIFT", "#1d57c8"), ("HOLD", "#f2a324"), ("RESET", "#5c6d80")))):
        x0 = 22 + i * 153
        d.rounded_rectangle([x0, 280, x0 + 132, 344], radius=10, fill=col)
        text_center(d, (x0 + 66, 312), lab, font("bahnschrift.ttf", 22), "#ffffff")
    d.line([(22, 370), (w - 22, 370)], fill="#c8d2dd", width=2)
    d.text((24, 388), "HENGAN · CHONGQING PHASE III  /  WIRELESS LINK  192.168.10.126", font=font("bahnschrift.ttf", 14), fill="#6d7f94")
    im.save(TEX / "agv_hmi.jpg", quality=93, subsampling=0)
    print("WROTE agv_hmi.jpg")


def tex_badges():
    # C10 pearl-white side badge
    w, h = 640, 120
    im = Image.new("RGB", (w, h), (221, 223, 224))
    # match noisy white paint
    arr = np.asarray(im, np.float32) + (fbm(h, w, 4, 8, 91)[..., None] - 0.5) * 6
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([18, 24, 30, 96], radius=5, fill="#1c6fd0")
    d.text((48, 20), "C10", font=font("bahnschrift.ttf", 56), fill="#222930")
    d.text((172, 33), "INTELLIGENT", font=font("bahnschrift.ttf", 23), fill="#4d5865")
    d.text((172, 62), "TRANSFER PLATFORM", font=font("bahnschrift.ttf", 23), fill="#4d5865")
    d.text((472, 38), "AUTONOMOUS", font=font("bahnschrift.ttf", 17), fill="#85909c")
    d.text((472, 61), "LOW PROFILE", font=font("bahnschrift.ttf", 17), fill="#85909c")
    im.save(TEX / "agv_badge_c10.jpg", quality=93, subsampling=0)

    # E10TC cobalt side marking (opaque, blends into blue paint)
    w, h = 720, 96
    base = np.zeros((h, w, 3), np.float32)
    n = fbm(h, w, 4, 8, 131)
    for c, v in enumerate((11, 41, 151)):
        base[..., c] = v + (n - 0.5) * 10
    im = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    d.text((22, 14), "TUSK", font=font("bahnschrift.ttf", 54), fill="#f0f4ff")
    d.line([(188, 22), (188, 74)], fill="#d4e1ff", width=3)
    d.text((212, 21), "E10-0C3T", font=font("bahnschrift.ttf", 38), fill="#f0f4ff")
    d.text((470, 24), "AUTOMATED GUIDED VEHICLE", font=font("bahnschrift.ttf", 17), fill="#b7caf9")
    im.save(TEX / "agv_badge_e10tc.jpg", quality=93, subsampling=0)

    # E10TH cobalt deck/side marking
    base = np.zeros((h, w, 3), np.float32)
    n = fbm(h, w, 4, 8, 133)
    for c, v in enumerate((11, 41, 151)):
        base[..., c] = v + (n - 0.5) * 10
    im = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    d.text((22, 14), "TUSK", font=font("bahnschrift.ttf", 54), fill="#f0f4ff")
    d.line([(188, 22), (188, 74)], fill="#d4e1ff", width=3)
    d.text((212, 21), "E10-TH", font=font("bahnschrift.ttf", 38), fill="#f0f4ff")
    d.text((404, 24), "MAST LIFT  /  1880 mm", font=font("bahnschrift.ttf", 19), fill="#b7caf9")
    im.save(TEX / "agv_badge_e10th.jpg", quality=93, subsampling=0)

    # dark graphite end-cap word-mark
    w, h = 512, 128
    base = np.zeros((h, w, 3), np.float32)
    n = fbm(h, w, 4, 8, 137)
    for c, v in enumerate((39, 43, 49)):
        base[..., c] = v + (n - 0.5) * 8
    im = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    text_center(d, (w // 2, h // 2 - 3), "TUSK", font("bahnschrift.ttf", 82), "#f4f5f6")
    im.save(TEX / "agv_mark_tusk.jpg", quality=94, subsampling=0)

    # C10 cobalt front lettering on pearl white
    w, h = 512, 128
    base = np.zeros((h, w, 3), np.float32)
    n = fbm(h, w, 4, 8, 139)
    for c, v in enumerate((221, 223, 224)):
        base[..., c] = v + (n - 0.5) * 5
    im = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(im)
    text_center(d, (w // 2, h // 2 - 6), "C10", font("bahnschrift.ttf", 66), "#33404f")
    d.line([(88, 97), (424, 97)], fill="#8c98a5", width=3)
    d.text((132, 103), "AUTONOMOUS  PLATFORM", font=font("bahnschrift.ttf", 16), fill="#6d7a88")
    im.save(TEX / "agv_mark_c10.jpg", quality=94, subsampling=0)
    for n in ("agv_badge_c10.jpg", "agv_badge_e10tc.jpg", "agv_badge_e10th.jpg", "agv_mark_tusk.jpg", "agv_mark_c10.jpg"):
        print("WROTE", n)


def _decal_canvas(w, h):
    return Image.new("RGBA", (w, h), (0, 0, 0, 0))


def _emblem(d, cx, cy, s, color):
    """Original abstract 'beaver/hex' service mark used on the C10 white body."""
    # hexagonal shield with a stylised beaver-tail notch and survey cross
    pts = []
    for i in range(6):
        a = math.pi / 6 + i * math.pi / 3
        pts.append((cx + s * math.cos(a), cy + s * math.sin(a)))
    d.line(pts + [pts[0]], fill=color, width=max(3, s // 7), joint="curve")
    d.line([(cx - s * 0.48, cy + s * 0.10), (cx - s * 0.06, cy + s * 0.44),
            (cx + s * 0.50, cy - s * 0.34)], fill=color, width=max(3, s // 8), joint="curve")
    d.line([(cx - s * 0.12, cy - s * 0.04), (cx + s * 0.52, cy + s * 0.46)],
           fill=color, width=max(2, s // 12))
    d.ellipse([cx - s * 0.22, cy + s * 0.04, cx + s * 0.05, cy + s * 0.20], outline=color,
              width=max(2, s // 14))


def tex_decals():
    """Transparent vinyl decals used on the three AGVs (original artwork)."""
    # --- C10 pearl body: logo + Chinese wordmark + subtle grey accent band ---
    w, h = 1024, 300
    im = _decal_canvas(w, h)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([10, 235, 1014, 272], radius=8, fill=(193, 197, 201, 55))
    _emblem(d, 102, 100, 58, (47, 55, 64, 255))
    d.text((182, 29), "河狸智能", font=font("msyhbd.ttc", 72), fill=(52, 59, 67, 255))
    d.text((184, 128), "H E L I   I N T E L L I G E N C E", font=font("bahnschrift.ttf", 21),
           fill=(115, 123, 132, 255))
    d.line([(184, 170), (470, 170)], fill=(139, 146, 154, 200), width=2)
    d.text((492, 159), "AUTONOMOUS  TRANSFER  PLATFORM", font=font("bahnschrift.ttf", 18),
           fill=(126, 134, 143, 210))
    im.save(TEX / "agv_c10_side.png")
    print("WROTE agv_c10_side.png")

    # --- E10TC / E10TH cobalt side badge: red origin mark + TUSK + model code ---
    w, h = 1024, 240
    im = _decal_canvas(w, h)
    d = ImageDraw.Draw(im)
    # small red folded-ribbon mark
    d.polygon([(18, 88), (96, 88), (120, 120), (96, 152), (18, 152), (42, 120)], fill=(205, 33, 38, 255))
    d.polygon([(46, 101), (96, 101), (108, 120), (96, 139), (46, 139), (58, 120)], fill=(245, 238, 229, 255))
    d.text((144, 43), "TUSK", font=font("bahnschrift.ttf", 100), fill=(241, 244, 249, 255))
    d.text((410, 62), "E10-0C3T", font=font("bahnschrift.ttf", 70), fill=(241, 244, 249, 255))
    d.text((412, 140), "AUTOMATED  GUIDED  VEHICLE", font=font("bahnschrift.ttf", 20),
           fill=(205, 218, 243, 225))
    d.text((760, 146), "CE", font=font("bahnschrift.ttf", 24), fill=(220, 229, 248, 220))
    im.save(TEX / "agv_e10tc_side.png")
    print("WROTE agv_e10tc_side.png")

    w, h = 1024, 240
    im = _decal_canvas(w, h)
    d = ImageDraw.Draw(im)
    d.polygon([(18, 88), (96, 88), (120, 120), (96, 152), (18, 152), (42, 120)], fill=(205, 33, 38, 255))
    d.polygon([(46, 101), (96, 101), (108, 120), (96, 139), (46, 139), (58, 120)], fill=(245, 238, 229, 255))
    d.text((144, 43), "TUSK", font=font("bahnschrift.ttf", 100), fill=(241, 244, 249, 255))
    d.text((410, 62), "E10-TH", font=font("bahnschrift.ttf", 70), fill=(241, 244, 249, 255))
    d.text((412, 140), "MAST  LIFT  /  1880  mm", font=font("bahnschrift.ttf", 21),
           fill=(205, 218, 243, 225))
    im.save(TEX / "agv_e10th_side.png")
    print("WROTE agv_e10th_side.png")

    # --- Front blue-band machinery plate (E10TC / E10TH lower nose) ---
    w, h = 640, 132
    im = _decal_canvas(w, h)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([2, 8, 638, 124], radius=12, fill=(235, 239, 244, 238), outline=(118, 130, 145, 255), width=2)
    d.rectangle([16, 20, 44, 48], fill=(38, 41, 45, 255))
    d.text((58, 16), "TUSK  E10 SERIES", font=font("bahnschrift.ttf", 30), fill=(32, 39, 48, 255))
    d.text((58, 57), "AUTONOMOUS GUIDED VEHICLE  ·  DC 48 V  ·  1500 kg", font=font("bahnschrift.ttf", 15),
           fill=(75, 86, 100, 255))
    d.line([(58, 85), (612, 85)], fill=(168, 177, 188, 255), width=2)
    # tiny barcode / serial
    rng = np.random.default_rng(421)
    x = 60
    while x < 300:
        bw = int(rng.integers(2, 6))
        if rng.random() > 0.45:
            d.rectangle([x, 94, x + bw, 118], fill=(43, 49, 56, 255))
        x += bw + 2
    d.text((330, 91), "S/N  E10-2024-0C3T", font=font("bahnschrift.ttf", 17), fill=(64, 74, 86, 255))
    d.ellipse([572, 92, 616, 118], outline=(71, 82, 95, 255), width=2)
    d.text((585, 94), "CE", font=font("bahnschrift.ttf", 17), fill=(71, 82, 95, 255))
    im.save(TEX / "agv_e10_front_plate.png")
    print("WROTE agv_e10_front_plate.png")

    # --- Small amber warning triangle decal for the front centre cap ---
    w = h = 128
    im = _decal_canvas(w, h)
    d = ImageDraw.Draw(im)
    d.polygon([(64, 8), (122, 112), (6, 112)], fill=(246, 190, 22, 255), outline=(39, 36, 30, 255))
    d.polygon([(64, 28), (104, 100), (24, 100)], fill=(32, 30, 27, 255))
    d.text((54, 46), "!", font=font("bahnschrift.ttf", 56), fill=(246, 190, 22, 255))
    im.save(TEX / "agv_warn_triangle.png")
    print("WROTE agv_warn_triangle.png")


def main():
    tex_paint()
    tex_hmi()
    tex_badges()
    tex_decals()


if __name__ == "__main__":
    main()
