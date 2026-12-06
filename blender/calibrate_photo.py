"""Calibrate one campus photo against a flat wall: camera tilt/roll relative to the wall, a frontal (rectified) image
of the wall in metres, and the camera's distance and height in front of it.

    python blender/calibrate_photo.py IMG_5119.JPG --panel 1.2x0.6 [--roi x0,y0,x1,y1] [--out name]

How: the lens is known from EXIF (35 mm-equivalent focal length -> focal in pixels). Line segments (OpenCV LSD) on
the wall's panel joints give the vertical and horizontal vanishing points; from those and the focal length we get the
wall's orientation in camera space. Warping the photo by K R K^-1 turns the camera to face the wall squarely; the panel
joints (known size, --panel) then set the metres-per-pixel scale.

Writes E:\\upes-blender\\calib\\<out>.json (rotation, scale, distance, rectifying homography) and <out>_rect.jpg.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

PHOTOS = Path(r"E:\upes-photos\2026-12-01-campus-drive")
OUT = Path(r"E:\upes-blender\calib")


def focal_px(img: Image.Image, w: int, h: int) -> float:
    f35 = (img.getexif().get_ifd(0x8769) or {}).get(41989)
    if not f35:
        raise SystemExit("photo has no 35 mm-equivalent focal length in EXIF")
    return f35 / 43.27 * math.hypot(w, h)          # 35 mm equivalent is defined on the 43.27 mm diagonal


def vanishing_point(segs: np.ndarray) -> np.ndarray:
    """Least-squares intersection of lines (homogeneous), weighted by segment length; RANSAC for robustness."""
    p1 = np.c_[segs[:, :2], np.ones(len(segs))]
    p2 = np.c_[segs[:, 2:], np.ones(len(segs))]
    L = np.cross(p1, p2)
    L /= np.linalg.norm(L[:, :2], axis=1, keepdims=True)
    w = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    rng = np.random.default_rng(0)
    best, best_in = None, None
    for _ in range(800):
        i, j = rng.choice(len(L), 2, replace=False)
        v = np.cross(L[i], L[j])
        if abs(v[2]) < 1e-12:
            v = v / np.linalg.norm(v)
        else:
            v = v / v[2]
        mid = (p1 + p2) / 2
        # angle between each segment and the line from its midpoint to v
        d = (v[:2] - mid[:, :2] * (v[2] if abs(v[2]) > 1e-12 else 0))
        seg = p2[:, :2] - p1[:, :2]
        cosang = np.abs((d * seg).sum(1)) / (np.linalg.norm(d, axis=1) * np.linalg.norm(seg, axis=1) + 1e-9)
        inl = cosang > math.cos(math.radians(0.6))
        if best_in is None or w[inl].sum() > w[best_in].sum():
            best, best_in = v, inl
    A = L[best_in] * w[best_in, None]
    _, _, vt = np.linalg.svd(A)
    v = vt[-1]
    return v, best_in


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("photo")
    ap.add_argument("--panel", default="1.2x0.6", help="panel joint spacing W x H in metres")
    ap.add_argument("--roi", help="x0,y0,x1,y1 of plain wall to take lines from (full-res px)")
    ap.add_argument("--out")
    a = ap.parse_args()
    pil = Image.open(PHOTOS / a.photo)
    img = np.asarray(ImageOps.exif_transpose(pil).convert("RGB"))
    H, W = img.shape[:2]
    f = focal_px(pil, W, H)
    K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]])
    gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    x0, y0, x1, y1 = map(int, a.roi.split(",")) if a.roi else (0, 0, W, H)
    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    segs = lsd.detect(gray[y0:y1, x0:x1])[0].reshape(-1, 4) + [x0, y0, x0, y0]
    length = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    segs = segs[length > 80]
    ang = np.degrees(np.arctan2(segs[:, 3] - segs[:, 1], segs[:, 2] - segs[:, 0])) % 180
    vert = segs[np.abs(ang - 90) < 12]
    horiz = segs[(ang < 20) | (ang > 160)]
    vv, vin = vanishing_point(vert)
    hv, hin = vanishing_point(horiz)
    Ki = np.linalg.inv(K)
    # wall axes in camera space (camera: x right, y down, z forward)
    up = Ki @ vv
    up = up / np.linalg.norm(up)
    if up[1] > 0:                                   # point up the wall (image y is down)
        up = -up
    right = Ki @ hv
    right = right / np.linalg.norm(right)
    if right[0] < 0:
        right = -right
    right = right - up * (right @ up)                # orthogonalise
    right /= np.linalg.norm(right)
    normal = np.cross(right, up)                    # points from the wall towards the camera... check sign
    if normal[2] > 0:
        normal = -normal
    # rotation that maps wall axes to a frontal camera: x=right, y=down(-up), z=into wall(-normal)
    R = np.stack([right, -up, -normal])             # rows: new camera axes expressed in old camera coords
    Hr = K @ R @ Ki
    # keep the whole wall in frame
    corners = np.array([[0, 0, 1], [W, 0, 1], [W, H, 1], [0, H, 1]], float).T
    c = Hr @ corners
    c = c[:2] / c[2]
    T = np.array([[1, 0, -c[0].min()], [0, 1, -c[1].min()], [0, 0, 1]])
    Hf = T @ Hr
    ow, oh = int(c[0].max() - c[0].min()), int(c[1].max() - c[1].min())
    scale_down = min(1.0, 6000 / max(ow, oh))
    S = np.diag([scale_down, scale_down, 1])
    Hf = S @ Hf
    rect = cv2.warpPerspective(img, Hf, (int(ow * scale_down), int(oh * scale_down)), flags=cv2.INTER_LANCZOS4)
    tilt = math.degrees(math.asin(-normal[1]))      # + = camera pitched up relative to the wall
    yaw = math.degrees(math.atan2(normal[0], -normal[2]))
    out = a.out or Path(a.photo).stem
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rect).save(OUT / f"{out}_rect.jpg", quality=92)
    res = {"photo": a.photo, "size": [W, H], "focal_px": f, "K": K.tolist(), "R_wall_to_frontal": R.tolist(),
           "H_photo_to_rect": Hf.tolist(), "rect_size": [rect.shape[1], rect.shape[0]],
           "camera_pitch_up_deg": tilt, "camera_yaw_off_normal_deg": yaw,
           "vp_vertical": (vv / vv[2]).tolist() if abs(vv[2]) > 1e-9 else vv.tolist(),
           "vp_horizontal": (hv / hv[2]).tolist() if abs(hv[2]) > 1e-9 else hv.tolist(),
           "lines_used": [int(vin.sum()), int(hin.sum())], "panel_m": a.panel}
    (OUT / f"{out}.json").write_text(json.dumps(res, indent=1))
    print(json.dumps({k: res[k] for k in ("focal_px", "camera_pitch_up_deg", "camera_yaw_off_normal_deg",
                                          "lines_used", "rect_size")}, indent=1))


if __name__ == "__main__":
    main()
