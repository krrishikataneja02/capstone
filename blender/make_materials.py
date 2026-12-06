"""Make tileable wall materials for the Blender scenes from our own campus photos.

    python blender/make_materials.py [granite] [strip]     (default: both)

granite  Block 6/7 exposed-aggregate panels. Clean patches of the sunlit wall in IMG_5119 (the "BLOCK6 SIDE VIEW"
         original) are flattened (lighting gradient removed) and quilted into a seamless 2048 px tile.
         Panel joints are NOT in the texture: the shader draws them, so the panel size can follow the real wall.
strip    The grey-green strip stone on the stair towers / IT tower. A random strip layout (row heights and lengths
         measured from the close-ups) is filled with strip faces cut from IMG_5116 (frontal close-up), with dark
         recessed joints. Writes colour + height (for bump) as a seamless 1 m x 1 m tile.

Sources are the full-resolution originals on E:\\upes-photos (never copied into OneDrive); output goes to
E:\\upes-blender\\textures. Deterministic: fixed random seeds.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps
from scipy.ndimage import binary_dilation, find_objects, label, uniform_filter, uniform_filter1d

PHOTOS = Path(r"E:\upes-photos\2026-12-01-campus-drive")
OUT = Path(r"E:\upes-blender\textures")
N = 2048


def load(name: str) -> np.ndarray:
    return np.asarray(ImageOps.exif_transpose(Image.open(PHOTOS / name)).convert("RGB"), dtype=np.float32) / 255.0


def flatten(img: np.ndarray, radius: int) -> np.ndarray:
    """Divide out slow lighting changes so patches from different parts of the wall match."""
    pil = Image.fromarray((img * 255).astype(np.uint8))
    low = np.asarray(pil.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255.0
    return np.clip(img / np.maximum(low, 1e-3) * img.reshape(-1, 3).mean(0), 0, 1)


def feather(n: int, ov: int) -> np.ndarray:
    w = np.ones(n, np.float32)
    ramp = (np.arange(ov) + 0.5) / ov
    w[:ov], w[-ov:] = ramp, ramp[::-1]
    return w


# ---------------------------------------------------------------- granite (exposed aggregate)
def granite() -> None:
    src = load("IMG_5119.JPG")                      # 4032 x 3024, wall roughly frontal
    # sunlit, mural-free wall: right of the expansion groove, above the plane circle (full-res px)
    region = src[520:1250, 2580:3330]   # display (2048 px) x 1310-1690, y 265-635
    region = flatten(region, 60)
    region = region[110:]                           # drop the parapet coping band at the top
    lum = region.mean(2)
    sat = region.max(2) - region.min(2)
    # joint lines: white vertical sealant and thin dark horizontal joints. Smoothing along each direction makes a
    # line stand out while the speckle averages away.
    local = uniform_filter(lum, 41)
    vlines = (uniform_filter1d(lum, 61, axis=0) - local) > 0.07
    hlines = (uniform_filter1d(lum, 61, axis=1) - local) < -0.07
    lines = vlines | hlines
    lab, n = label(lines)
    sizes = np.bincount(lab.ravel())
    keep = np.zeros(n + 1, bool)
    for i, sl in enumerate(find_objects(lab), 1):   # a joint is long; speckle clusters are short
        if sl and max(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start) > 50:
            keep[i] = True
    keep[0] = False
    bad = binary_dilation(keep[lab] | (sat > 0.2), iterations=10)
    print(f"granite: joints cover {bad.mean():.0%} of the source")
    rng = np.random.default_rng(6)
    P, OV = 112, 40                                 # patch size / overlap (panel rows are ~145 px here)
    cands = []
    for _ in range(20000):
        y, x = rng.integers(0, region.shape[0] - P), rng.integers(0, region.shape[1] - P)
        if bad[y:y + P, x:x + P].any() or abs(lum[y:y + P, x:x + P].mean() - np.median(lum)) > 0.05:
            continue
        cands.append((y, x))
        if len(cands) >= 400:
            break
    print(f"granite: {len(cands)} clean patches")
    # random stamps, each mostly opaque with a soft rim, wrapped round the tile edges: no grid, little averaging
    tex = np.zeros((N, N, 3), np.float32)
    filled = np.zeros((N, N), np.float32)
    r = np.minimum(np.arange(P) + 0.5, P - np.arange(P) - 0.5) / OV
    rim = np.clip(np.minimum(r[:, None], r[None, :]), 0, 1)
    rim = (rim * rim * (3 - 2 * rim))[..., None]
    k = 0
    while filled.min() < 0.999 and k < 20000:
        k += 1
        y, x = cands[rng.integers(len(cands))]
        ty, tx = int(rng.integers(N)), int(rng.integers(N))
        ys, xs = np.arange(ty, ty + P) % N, np.arange(tx, tx + P) % N
        blk = np.ix_(ys, xs)
        a = rim
        tex[blk] = tex[blk] * (1 - a) + region[y:y + P, x:x + P] * a
        filled[blk] = np.maximum(filled[blk], rim[..., 0])
    print(f"granite: {k} stamps")
    # restore crispness lost in the feathered seams
    pil = Image.fromarray((np.clip(tex, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.UnsharpMask(2, 40, 2))
    OUT.mkdir(parents=True, exist_ok=True)
    pil.save(OUT / "granite_aggregate_diff.png")
    print("  ->", OUT / "granite_aggregate_diff.png", "(covers ~", round(N / 240, 1), "m at the photo's ~240 px/m)")


def make_seamless(img: np.ndarray, ov: int) -> np.ndarray:
    """img is (N+ov) square; cross-fade the extra ov strip onto the start so the N x N result wraps."""
    out = img[:N, :N].copy()
    ramp = ((np.arange(ov) + 0.5) / ov)[None, :, None]
    out[:, :ov] = img[:N, N:N + ov] * (1 - ramp) + out[:, :ov] * ramp
    rampy = ((np.arange(ov) + 0.5) / ov)[:, None, None]
    out[:ov, :] = img[N:N + ov, :N] * (1 - rampy) + out[:ov, :] * rampy
    return out


# ---------------------------------------------------------------- strip stone
def strip() -> None:
    src = load("IMG_5116.JPG")                      # frontal close-up of the strip stone
    src = flatten(src, 120)
    lum = src.mean(2)
    small = np.asarray(Image.fromarray((lum * 255).astype(np.uint8)).resize((lum.shape[1] // 8, lum.shape[0] // 8)),
                       np.float32) / 255
    joint_t = np.percentile(small, 22)              # joints are the darkest ~fifth of the wall
    rng = np.random.default_rng(7)
    PXM = N                                          # px per metre: the tile is 1 m x 1 m
    SRC_PXM = 3600                                   # close-up scale: strips 6-9 cm tall are 220-330 px in the photo

    # rows: heights 3.5-9 cm, normalised so they fill exactly 1 m
    hs = []
    while sum(hs) < 1.0:
        hs.append(float(rng.choice([0.035, 0.045, 0.055, 0.065, 0.075, 0.09], p=[.1, .2, .25, .2, .15, .1])))
    hs = np.array(hs) / sum(hs)
    col = np.zeros((N, N, 3), np.float32)
    height = np.zeros((N, N), np.float32)
    joint_rgb = np.array([0.20, 0.19, 0.17], np.float32)
    col[:] = joint_rgb
    J = max(2, int(0.009 * PXM))                     # 9 mm joints
    y0 = 0
    for h in hs:
        hp = int(round(h * PXM))
        x = int(rng.integers(0, N))
        end = x + N
        while x < end:
            L = int(rng.uniform(0.12, 0.65) * PXM)
            L = min(L, end - x)
            face = pick_face(src, small, joint_t, rng, (hp - J) * SRC_PXM // PXM, L * SRC_PXM // PXM)
            face = np.asarray(Image.fromarray((face * 255).astype(np.uint8)).resize((max(L - J, 1), max(hp - J, 1))),
                              np.float32) / 255
            g = face.mean(2, keepdims=True)
            face = (g + (face - g) * 0.55) * rng.uniform(0.86, 1.12)          # less tint, per-strip brightness
            proud = rng.uniform(0.75, 1.0)                                    # strips sit at slightly different depths
            ys = np.arange(y0 + J // 2, y0 + J // 2 + face.shape[0]) % N
            xs = np.arange(x + J // 2, x + J // 2 + face.shape[1]) % N
            col[np.ix_(ys, xs)] = face
            hgt = np.full(face.shape[:2], proud, np.float32)
            e = 3                                                              # chipped, rounded edges
            if min(hgt.shape) <= 2 * e:
                height[np.ix_(ys, xs)] = hgt
                x += L
                continue
            hgt[:e] *= np.linspace(0.4, 1, e)[:, None]
            hgt[-e:] *= np.linspace(1, 0.4, e)[:, None]
            hgt[:, :e] *= np.linspace(0.4, 1, e)[None]
            hgt[:, -e:] *= np.linspace(1, 0.4, e)[None]
            height[np.ix_(ys, xs)] = hgt
            x += L
        y0 += hp
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray((np.clip(col, 0, 1) * 255).astype(np.uint8)).save(OUT / "strip_stone_diff.png")
    Image.fromarray((height * 255).astype(np.uint8)).save(OUT / "strip_stone_height.png")
    print("strip stone ->", OUT / "strip_stone_diff.png", f"({len(hs)} rows per metre)")


def pick_face(src, small, joint_t, rng, hp, L):
    """A joint-free rectangle of the close-up (hp x L px at photo scale); falls back to the best of 60 tries."""
    H, W = src.shape[:2]
    hp, L = max(8, min(hp, H // 3)), max(8, min(L, W - 2))
    best, bscore = None, -1.0
    for _ in range(60):
        y, x = int(rng.integers(0, H - hp)), int(rng.integers(0, W - L))
        s = small[y // 8:(y + hp) // 8 + 1, x // 8:(x + L) // 8 + 1]
        score = float(np.percentile(s, 3))
        if score > bscore:
            best, bscore = (y, x), score
        if score > joint_t * 1.25:
            break
    y, x = best
    return src[y:y + hp, x:x + L]


if __name__ == "__main__":
    what = sys.argv[1:] or ["granite", "strip"]
    if "granite" in what:
        granite()
    if "strip" in what:
        strip()
