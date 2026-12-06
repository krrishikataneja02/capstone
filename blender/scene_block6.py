"""Block 6, built in Blender from our measurements and photos, rendered with Cycles.

    blender -b --factory-startup --python blender/scene_block6.py -- [--view photo|hero|aerial] [--samples 256]
                                                                     [--pct 50] [--out PATH] [--save PATH.blend]

Everything comes from data: the footprint (web/data/geo.generated.json), blender/block6.json (heights, offsets and
details measured on the calibrated photo), the photo-made textures (make_materials.py, cut_murals.py) and Poly Haven
CC0 assets (fetch_assets.py). The "photo" view puts the camera exactly where IMG_5119 was taken (pose recovered by
calibrate_photo.py), with the sun where it was at 12:40 IST on 2026-12-01, so the render can be laid beside the photo.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
E = Path(r"E:\upes-blender")
TEX, ASSETS, CAL = E / "textures", E / "assets", E / "calib"
M = json.loads((HERE / "block6.json").read_text(encoding="utf-8"))
LAT, LON = 30.41717, 77.96819


# ------------------------------------------------------------------ args
def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--view", default="photo", choices=["photo", "hero", "aerial"])
    ap.add_argument("--samples", type=int, default=256)
    ap.add_argument("--pct", type=int, default=50)
    ap.add_argument("--out")
    ap.add_argument("--save")
    ap.add_argument("--time", default=M["photo"]["taken_ist"], help="IST 'YYYY-MM-DD HH:MM:SS' for the sun")
    ap.add_argument("--export", help="write the block as a .glb for the web twin instead of rendering")
    return ap.parse_args(argv)


# ------------------------------------------------------------------ web export
# Materials the web twin rebuilds itself from the same textures (web/js/models.js), keyed by name; they leave
# Blender as plain colours. Everything else (murals, pots, glass, foliage) is exported as it is.
WEB_REBUILT = {
    "granite": (0.30, 0.27, 0.22), "dark_granite": (0.08, 0.08, 0.085), "strip_stone": (0.55, 0.55, 0.52),
    "coping": (0.50, 0.50, 0.48), "roof": (0.35, 0.34, 0.32), "rubble": (0.40, 0.38, 0.34), "paving": (0.45, 0.44, 0.42),
}


def _web_image(img, max_px: int, fmt: str):
    """A downscaled copy of an image, saved next to the renders, so the exporter embeds the small file."""
    out = E / "web-export" / f"{Path(img.filepath).stem}_{max_px}.{'png' if fmt == 'PNG' else 'jpg'}"
    out.parent.mkdir(parents=True, exist_ok=True)
    small = img.copy()
    w, h = small.size
    if max(w, h) > max_px:
        k = max_px / max(w, h)
        small.scale(max(1, round(w * k)), max(1, round(h * k)))
    small.filepath_raw = str(out)
    small.file_format = fmt
    small.save()
    return bpy.data.images.load(str(out), check_existing=False)


def export_web(path: str) -> None:
    """Block 6 as a .glb in campus coordinates (Blender x = east, y = north, metres; glTF's y-up conversion makes it
    the twin's scene axes exactly). Shader-only effects are flattened so the exporter can read every material."""
    for mat in bpy.data.materials:
        if mat.use_nodes and mat.name.startswith("planter_pot"):
            # the pot keeps only a small colour map (its 2k normal/roughness maps are 17 MB and invisible at web scale)
            diff = next((n.image for n in mat.node_tree.nodes if n.bl_idname == "ShaderNodeTexImage"
                         and n.image and "diff" in n.image.name), None)
            nt, bsdf = nodes_of(mat)
            if diff:
                t = nt.nodes.new("ShaderNodeTexImage")
                t.image = _web_image(diff, 512, "JPEG")
                nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
            else:
                bsdf.inputs["Base Color"].default_value = (0.42, 0.2, 0.12, 1)
            bsdf.inputs["Roughness"].default_value = 0.85
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        nt = mat.node_tree
        if mat.name in WEB_REBUILT:
            _, bsdf = nodes_of(mat)
            bsdf.inputs["Base Color"].default_value = (*WEB_REBUILT[mat.name], 1)
            bsdf.inputs["Roughness"].default_value = 0.8
        elif mat.name.startswith("mural_"):
            tex = next(n for n in nt.nodes if n.bl_idname == "ShaderNodeTexImage")
            img = _web_image(tex.image, 1024, "PNG")     # keep the .glb small; murals are a few metres wide
            _, bsdf = nodes_of(mat)
            t = nt.nodes.new("ShaderNodeTexImage")
            t.image = img
            t.extension = "CLIP"
            nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
            nt.links.new(t.outputs["Alpha"], bsdf.inputs["Alpha"])
            bsdf.inputs["Roughness"].default_value = 0.6
        elif any(n.bl_idname == "ShaderNodeAttribute" for n in nt.nodes):   # foliage: its base colour, no tint
            mix = next(n for n in nt.nodes if n.bl_idname == "ShaderNodeMix")
            rgb = tuple(mix.inputs[6].default_value)[:3]
            _, bsdf = nodes_of(mat)
            bsdf.inputs["Base Color"].default_value = (*rgb, 1)
            bsdf.inputs["Roughness"].default_value = 0.6
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True,
                              export_cameras=False, export_lights=False, export_image_format="AUTO")
    print("exported", path)


# ------------------------------------------------------------------ sun (NOAA)
def sun_position(ist: str) -> tuple[float, float]:
    """(azimuth from north clockwise, elevation) in degrees for Bidholi."""
    t = datetime.strptime(ist, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=5, minutes=30)))
    t = t.astimezone(timezone.utc)
    jd = t.timestamp() / 86400 + 2440587.5
    jc = (jd - 2451545) / 36525
    L0 = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360
    Ma = 357.52911 + jc * (35999.05029 - 0.0001537 * jc)
    e = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc)
    C = (math.sin(math.radians(Ma)) * (1.914602 - jc * (0.004817 + 0.000014 * jc))
         + math.sin(math.radians(2 * Ma)) * (0.019993 - 0.000101 * jc) + math.sin(math.radians(3 * Ma)) * 0.000289)
    lam = L0 + C - 0.00569 - 0.00478 * math.sin(math.radians(125.04 - 1934.136 * jc))
    eps0 = 23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60
    eps = eps0 + 0.00256 * math.cos(math.radians(125.04 - 1934.136 * jc))
    dec = math.degrees(math.asin(math.sin(math.radians(eps)) * math.sin(math.radians(lam))))
    y = math.tan(math.radians(eps / 2)) ** 2
    eqt = 4 * math.degrees(y * math.sin(2 * math.radians(L0)) - 2 * e * math.sin(math.radians(Ma))
                           + 4 * e * y * math.sin(math.radians(Ma)) * math.cos(2 * math.radians(L0))
                           - 0.5 * y * y * math.sin(4 * math.radians(L0)) - 1.25 * e * e * math.sin(2 * math.radians(Ma)))
    mins = t.hour * 60 + t.minute + t.second / 60
    tst = (mins + eqt + 4 * LON) % 1440
    ha = tst / 4 - 180
    zen = math.degrees(math.acos(math.sin(math.radians(LAT)) * math.sin(math.radians(dec))
                                 + math.cos(math.radians(LAT)) * math.cos(math.radians(dec)) * math.cos(math.radians(ha))))
    az = (math.degrees(math.acos(((math.sin(math.radians(LAT)) * math.cos(math.radians(zen))) - math.sin(math.radians(dec)))
                                 / (math.cos(math.radians(LAT)) * math.sin(math.radians(zen))))) + 180) % 360
    if ha <= 0:
        az = (540 - az) % 360
    return az, 90 - zen


# ------------------------------------------------------------------ geometry helpers
def footprint(fid: str):
    g = json.loads((ROOT / "web/data/geo.generated.json").read_text(encoding="utf-8"))
    for b in g["buildings"]:
        if b["id"] == fid:
            return b
    raise SystemExit(f"footprint {fid} not found")


def footprint_by_number(n: str):
    import csv
    with open(ROOT / "blueprint/labels.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            if r["number"] == n.zfill(3):
                return footprint(r["footprint_id"])
    raise SystemExit(f"#{n} not in labels.csv")


def new_obj(name, mesh, parent=None, coll=None):
    o = bpy.data.objects.new(name, mesh)
    (coll or bpy.context.scene.collection).objects.link(o)
    if parent:
        o.parent = parent
    return o


def box(name, x, y, z, mat, parent=None, coll=None):
    """Axis-aligned box in the parent's frame: x=(x0,x1), y=(y0,y1), z=(z0,z1)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x = x[0] if v.co.x < 0 else x[1]
        v.co.y = y[0] if v.co.y < 0 else y[1]
        v.co.z = z[0] if v.co.z < 0 else z[1]
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    return new_obj(name, me, parent, coll)


def prism(name, pts, z0, z1, mat, parent=None, coll=None):
    """Extrude a 2D polygon (counter-clockwise or not) from z0 to z1."""
    bm = bmesh.new()
    bot = [bm.verts.new((p[0], p[1], z0)) for p in pts]
    top = [bm.verts.new((p[0], p[1], z1)) for p in pts]
    bm.faces.new(bot[::-1])
    bm.faces.new(top)
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((bot[i], bot[j], top[j], top[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    return new_obj(name, me, parent, coll)


def coping_ring(name, x, y, top, mat, parent, open_side=None):
    c = M["coping"]
    return box(name, (x[0] - c["out"], x[1] + c["out"]), (y[0] - c["out"], y[1] + c["out"]), (top - c["h"], top + 0.005),
               mat, parent)


# ------------------------------------------------------------------ materials
def nodes_of(mat):
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs[0], out.inputs[0])
    return nt, bsdf


def img_node(nt, path, colour=True, box_scale=None, coords="Object", alpha=False):
    img = bpy.data.images.load(str(path), check_existing=True)
    if not colour:
        img.colorspace_settings.name = "Non-Color"
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = img
    if box_scale:
        t.projection = "BOX"
        t.projection_blend = 0.15
        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (1 / box_scale,) * 3
        nt.links.new(tc.outputs[coords], mp.inputs[0])
        nt.links.new(mp.outputs[0], t.inputs[0])
    return t


def math_node(nt, op, a, b=None, c=None):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    for i, v in enumerate((a, b, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            n.inputs[i].default_value = v
        else:
            nt.links.new(v, n.inputs[i])
    return n.outputs[0]


def mat_granite(name="granite", value=1.0, rough=0.85, joints=True):
    """Photo-quilted exposed aggregate + per-panel tone + joints (white vertical sealant, dark horizontal)."""
    mat = bpy.data.materials.new(name)
    nt, bsdf = nodes_of(mat)
    tex = img_node(nt, TEX / "granite_aggregate_diff.png", box_scale=2048 / 240)
    col = tex.outputs[0]
    p = M["panels"]
    if joints:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
        sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["Object"], sep_p.inputs[0])
        nt.links.new(tc.outputs["Normal"], sep_n.inputs[0])
        nx = math_node(nt, "ABSOLUTE", sep_n.outputs[0])
        ny = math_node(nt, "ABSOLUTE", sep_n.outputs[1])
        nz = math_node(nt, "ABSOLUTE", sep_n.outputs[2])
        h = math_node(nt, "ADD", math_node(nt, "MULTIPLY", sep_p.outputs[0], ny),
                      math_node(nt, "MULTIPLY", sep_p.outputs[1], nx))
        z = sep_p.outputs[2]

        def line(coord, off, period, half):
            u = math_node(nt, "DIVIDE", math_node(nt, "SUBTRACT", coord, off), period)
            d = math_node(nt, "ABSOLUTE", math_node(nt, "SUBTRACT", math_node(nt, "FRACT", math_node(nt, "ADD", u, 0.5)), 0.5))
            return math_node(nt, "LESS_THAN", math_node(nt, "MULTIPLY", d, period), half), u

        vj, ucell = line(h, p["x_off"], p["w"], 0.006)
        hj, vcell = line(z, p["z_off"], p["h"], 0.004)
        vert = math_node(nt, "SUBTRACT", 1.0, nz)
        vj = math_node(nt, "MULTIPLY", vj, vert)
        hj = math_node(nt, "MULTIPLY", hj, vert)
        # per-panel tone: white noise of the panel's cell index
        cx = math_node(nt, "FLOOR", math_node(nt, "ADD", ucell, 0.5))
        cz = math_node(nt, "FLOOR", math_node(nt, "ADD", vcell, 0.5))
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(cx, comb.inputs[0])
        nt.links.new(cz, comb.inputs[1])
        nt.links.new(math_node(nt, "ROUND", math_node(nt, "MULTIPLY", nx, 10.0)), comb.inputs[2])
        wn = nt.nodes.new("ShaderNodeTexWhiteNoise")
        wn.noise_dimensions = "3D"
        nt.links.new(comb.outputs[0], wn.inputs["Vector"])
        tone = math_node(nt, "ADD", 0.94 * value, math_node(nt, "MULTIPLY", wn.outputs["Value"], 0.12 * value))
        mul = nt.nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        nt.links.new(col, mul.inputs[6])
        warm = nt.nodes.new("ShaderNodeCombineColor")
        nt.links.new(math_node(nt, "MULTIPLY", tone, 1.06), warm.inputs[0])
        nt.links.new(math_node(nt, "MULTIPLY", tone, 1.0), warm.inputs[1])
        nt.links.new(math_node(nt, "MULTIPLY", tone, 0.92), warm.inputs[2])
        nt.links.new(warm.outputs[0], mul.inputs[7])
        col = mul.outputs[2]
        white = nt.nodes.new("ShaderNodeMix")
        white.data_type = "RGBA"
        nt.links.new(vj, white.inputs["Factor"])
        nt.links.new(col, white.inputs[6])
        white.inputs[7].default_value = (0.62, 0.61, 0.58, 1)
        dark = nt.nodes.new("ShaderNodeMix")
        dark.data_type = "RGBA"
        nt.links.new(hj, dark.inputs["Factor"])
        nt.links.new(white.outputs[2], dark.inputs[6])
        dark.inputs[7].default_value = (0.05, 0.05, 0.05, 1)
        col = dark.outputs[2]
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.6
        bump.inputs["Distance"].default_value = 0.004
        nt.links.new(math_node(nt, "SUBTRACT", 1.0, math_node(nt, "MAXIMUM", vj, hj)), bump.inputs["Height"])
        nt.links.new(bump.outputs[0], bsdf.inputs["Normal"])
    else:
        mul = nt.nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        nt.links.new(col, mul.inputs[6])
        mul.inputs[7].default_value = (value, value, value, 1)
        col = mul.outputs[2]
    nt.links.new(col, bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    return mat


def mat_image_pbr(name, folder, base, scale, tint=None, sat=None, value=None, rough_mul=1.0):
    mat = bpy.data.materials.new(name)
    nt, bsdf = nodes_of(mat)
    d = img_node(nt, ASSETS / folder / f"{base}_diff_2k.jpg", box_scale=scale)
    col = d.outputs[0]
    if sat is not None or value is not None:
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 1.0 if sat is None else sat
        hsv.inputs["Value"].default_value = 1.0 if value is None else value
        nt.links.new(col, hsv.inputs["Color"])
        col = hsv.outputs[0]
    if tint:
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        nt.links.new(col, mix.inputs[6])
        mix.inputs[7].default_value = (*tint, 1)
        col = mix.outputs[2]
    nt.links.new(col, bsdf.inputs["Base Color"])
    r = img_node(nt, ASSETS / folder / f"{base}_rough_2k.jpg", colour=False, box_scale=scale)
    nt.links.new(math_node(nt, "MULTIPLY", r.outputs[0], rough_mul), bsdf.inputs["Roughness"])
    n = img_node(nt, ASSETS / folder / f"{base}_nor_gl_2k.jpg", colour=False, box_scale=scale)
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(n.outputs[0], nm.inputs["Color"])
    nt.links.new(nm.outputs[0], bsdf.inputs["Normal"])
    return mat


def mat_strip():
    mat = bpy.data.materials.new("strip_stone")
    nt, bsdf = nodes_of(mat)
    d = img_node(nt, TEX / "strip_stone_diff.png", box_scale=1.0)
    h = img_node(nt, TEX / "strip_stone_height.png", colour=False, box_scale=1.0)
    lift = nt.nodes.new("ShaderNodeMix")
    lift.data_type = "RGBA"
    lift.blend_type = "MULTIPLY"
    lift.inputs["Factor"].default_value = 1.0
    nt.links.new(d.outputs[0], lift.inputs[6])
    lift.inputs[7].default_value = (1.85, 1.82, 1.74, 1)      # the sunlit tower reads lighter than the granite
    nt.links.new(lift.outputs[2], bsdf.inputs["Base Color"])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = 0.012
    nt.links.new(h.outputs[0], bump.inputs["Height"])
    nt.links.new(bump.outputs[0], bsdf.inputs["Normal"])
    bsdf.inputs["Roughness"].default_value = 0.7
    return mat


def mat_plain(name, rgb, rough=0.5, metal=0.0, spec=0.5):
    mat = bpy.data.materials.new(name)
    nt, bsdf = nodes_of(mat)
    bsdf.inputs["Base Color"].default_value = (*rgb, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Specular IOR Level"].default_value = spec
    return mat


def mat_mural(name):
    mat = bpy.data.materials.new(name)
    nt, bsdf = nodes_of(mat)
    t = img_node(nt, TEX / f"{name}.png")
    t.extension = "CLIP"
    # the cut-out already carries the sunlit look; undo part of it so re-lighting doesn't wash it out
    bc = nt.nodes.new("ShaderNodeBrightContrast")
    bc.inputs["Bright"].default_value = -0.06
    bc.inputs["Contrast"].default_value = 0.22
    nt.links.new(t.outputs["Color"], bc.inputs["Color"])
    hs = nt.nodes.new("ShaderNodeHueSaturation")
    hs.inputs["Saturation"].default_value = 1.25
    nt.links.new(bc.outputs[0], hs.inputs["Color"])
    nt.links.new(hs.outputs[0], bsdf.inputs["Base Color"])
    nt.links.new(t.outputs["Alpha"], bsdf.inputs["Alpha"])
    bsdf.inputs["Roughness"].default_value = 0.5
    bsdf.inputs["Metallic"].default_value = 0.0
    return mat


# ------------------------------------------------------------------ scene parts
def build_block6(root, mats):
    f, b, g = M["front"], M["body"], M["groove"]
    gran, cop, dark = mats["granite"], mats["coping"], mats["dark_granite"]
    # front strip, split around the expansion groove
    box("front_w", (f["x"][0], g["x"][0]), tuple(f["y"]), (0, f["top"] - M["coping"]["h"]), gran, root)
    box("front_e", (g["x"][1], f["x"][1]), tuple(f["y"]), (0, f["top"] - M["coping"]["h"]), gran, root)
    box("groove", tuple(g["x"]), (g["depth"], f["y"][1]), (0, g["top"]), mats["groove"], root)
    coping_ring("front_coping", tuple(f["x"]), tuple(f["y"]), f["top"], cop, root)
    # set-back body, with the measured dip in its south parapet
    d = b["dip"]
    box("body_w", (0, d["x"][0]), tuple(b["y"]), (0, b["top"] - M["coping"]["h"]), gran, root)
    box("body_dip", tuple(d["x"]), (b["y"][0], b["y"][0] + 4.0), (0, d["top"] - M["coping"]["h"]), gran, root)
    box("body_dip_back", tuple(d["x"]), (b["y"][0] + 4.0, b["y"][1]), (0, b["top"] - M["coping"]["h"]), gran, root)
    box("body_e", (d["x"][1], f["x"][1]), tuple(b["y"]), (0, b["top"] - M["coping"]["h"]), gran, root)
    coping_ring("body_coping_w", (0, d["x"][0]), tuple(b["y"]), b["top"], cop, root)
    coping_ring("body_coping_dip", tuple(d["x"]), (b["y"][0], b["y"][0] + 4.0), d["top"], cop, root)
    coping_ring("body_coping_e", (d["x"][1], f["x"][1]), tuple(b["y"]), b["top"], cop, root)
    # projecting dark polished-granite volume (east of the murals) with its tall west window
    v = M["dark_volume"]
    box("dark_volume", tuple(v["x"]), tuple(v["y"]), (0, v["top"]), dark, root)
    w = v["window_west"]
    box("dark_volume_window", (v["x"][0] - 0.02, v["x"][0] + 0.05), tuple(w["y"]), tuple(w["z"]), mats["glass"], root)
    # murals: alpha cut-outs 5 cm proud of the wall (they cast their own relief shadows)
    murals = json.loads((TEX / "murals.json").read_text())
    for name, m in murals.items():
        me = bpy.data.meshes.new(name)
        bm = bmesh.new()
        vs = [bm.verts.new(c) for c in ((m["x0"], -0.05, m["y0"]), (m["x1"], -0.05, m["y0"]),
                                       (m["x1"], -0.05, m["y1"]), (m["x0"], -0.05, m["y1"]))]
        face = bm.faces.new(vs)
        uv = bm.loops.layers.uv.new()
        for loop, c in zip(face.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            loop[uv].uv = c
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat_mural(name))
        new_obj(name, me, root)
    # roof: a weathered concrete top so aerial views don't show bare granite
    box("roof_front", (0.25, f["x"][1] - 0.25), (0.25, f["y"][1]), (f["top"] - 0.4, f["top"] - 0.38), mats["roof"], root)


def build_tower(root, mats, to_local):
    t = M["tower"]
    fp = footprint_by_number(M["tower_id"])
    pts = [to_local(p) for p in fp["poly"]]
    prism("tower_79", pts, 0, t["top"] - M["coping"]["h"], mats["strip"], root)
    # coping on the tower: same outline, slightly bigger
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    big = [(cx + (p[0] - cx) * 1.012, cy + (p[1] - cy) * 1.012) for p in pts]
    prism("tower_coping", big, t["top"] - M["coping"]["h"], t["top"], mats["coping"], root)
    # stacked windows on its south face (the face nearest local y = min)
    south = min(range(len(pts)), key=lambda i: (pts[i][1] + pts[(i + 1) % len(pts)][1]))
    a, b2 = Vector((*pts[south], 0)), Vector((*pts[(south + 1) % len(pts)], 0))
    mid = (a + b2) / 2
    along = (b2 - a).normalized()
    out = Vector((along.y, -along.x, 0))
    if out.y > 0:
        out = -out
    for i, (sill, h) in enumerate(t["windows_south"]):
        ww = t["window_w"]
        me = bpy.data.meshes.new(f"tower_win{i}")
        bm = bmesh.new()
        shift = along * (t.get("window_shift", 0.0) * (1 if along.x >= 0 else -1))
        c0 = mid + shift + out * 0.02
        quad = [c0 - along * ww / 2, c0 + along * ww / 2]
        vs = [bm.verts.new((quad[0].x, quad[0].y, sill)), bm.verts.new((quad[1].x, quad[1].y, sill)),
              bm.verts.new((quad[1].x, quad[1].y, sill + h)), bm.verts.new((quad[0].x, quad[0].y, sill + h))]
        bm.faces.new(vs)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mats["glass"])
        new_obj(f"tower_win{i}", me, root)
        # dark aluminium frame band around it
        frame_out = 0.06
        me = bpy.data.meshes.new(f"tower_frame{i}")
        bm = bmesh.new()
        c1 = mid + shift + out * 0.015
        q = [c1 - along * (ww / 2 + frame_out), c1 + along * (ww / 2 + frame_out)]
        vs = [bm.verts.new((q[0].x, q[0].y, sill - frame_out)), bm.verts.new((q[1].x, q[1].y, sill - frame_out)),
              bm.verts.new((q[1].x, q[1].y, sill + h + frame_out)), bm.verts.new((q[0].x, q[0].y, sill + h + frame_out))]
        bm.faces.new(vs)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mats["frame"])
        new_obj(f"tower_frame{i}", me, root)


def build_bed(root, mats):
    bd = M["bed"]
    x, y, top = bd["x"], bd["y"], bd["top"]
    box("bench_wall", tuple(x), tuple(y), (0, top - 0.08), mats["rubble"], root)
    box("bench_coping", (x[0] - 0.03, x[1] + 0.03), (y[0] - 0.04, y[1] + 0.04), (top - 0.08, top), mats["coping"], root)
    box("bed", tuple(x), (y[1], 0.0), (0, bd["bed_top"]), mats["paving"], root)


def import_asset(folder, name, kind="objects"):
    f = next((ASSETS / folder).glob("*.blend"))
    with bpy.data.libraries.load(str(f), link=False) as (src, dst):
        setattr(dst, kind, [name])
    return getattr(dst, kind)[0]


def build_pots(root, mats, rng):
    ps = M["pot_size"]
    pot_src = import_asset("planter_pot_clay", "planter_pot_clay")
    dims = pot_src.dimensions
    s = ps["h"] / max(dims.z, 1e-6)
    for i, p in enumerate(M["pots"]):
        o = pot_src.copy()
        o.data = pot_src.data
        bpy.context.scene.collection.objects.link(o)
        o.parent = root
        o.scale = (ps["d"] / max(dims.x, 1e-6), ps["d"] / max(dims.y, 1e-6), s)
        o.location = (p["x"], p["y"], M["bed"]["bed_top"])
        o.rotation_euler = (0, 0, rng.uniform(0, 6.28))
        bougainvillea(f"bouga{i}", root, Vector((p["x"], p["y"], M["bed"]["bed_top"] + ps["h"] * 0.9)),
                      p["h"], p["spread"], p["colour"], mats, rng)


def bougainvillea(name, root, base, height, spread, colour, mats, rng):
    """Bonsai-style potted bougainvillea as in the photo: a short twisted trunk that forks low into a few long limbs
    reaching out sideways, each splitting into arching, drooping shoots; papery bract clusters crowd the outer
    shoots, with a few leaves. height = top above the pot rim, spread = total width (metres)."""
    bm = bmesh.new()
    clusters, leaves = [], []

    def tube(a, b, r0, r1):
        d = b - a
        L = d.length
        if L < 1e-4:
            return
        q = d.normalized().to_track_quat("Z", "Y")
        geom = bmesh.ops.create_cone(bm, cap_ends=False, segments=6, radius1=r0, radius2=r1, depth=L)
        bmesh.ops.transform(bm, matrix=Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4(), verts=geom["verts"])

    def limb(start, direction, length, r, depth, droop):
        p = start
        d = direction.normalized()
        n = 7
        for i in range(1, n + 1):
            t = i / n
            d = (d + Vector((rng.gauss(0, 0.18), rng.gauss(0, 0.18), rng.gauss(0, 0.12) - droop * t))).normalized()
            q = p + d * (length / n)
            tube(p, q, r * (1 - 0.6 * (i - 1) / n), r * (1 - 0.6 * i / n))
            if depth > 0 and i in (3, 5) and rng.random() < 0.85:
                side = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.uniform(0.1, 0.6)))
                limb(q, d + side * 0.8, length * rng.uniform(0.45, 0.7), r * 0.55, depth - 1, droop * 1.2)
            if t > 0.15 or depth == 0:
                for _ in range(4 if depth == 0 else 3):
                    clusters.append(q + Vector((rng.gauss(0, 0.16), rng.gauss(0, 0.13), rng.gauss(0, 0.11))))
                if rng.random() < 0.5:
                    leaves.append(q + Vector((rng.gauss(0, 0.1), rng.gauss(0, 0.1), rng.gauss(0, 0.08))))
            p = q

    soil = base - Vector((0, 0, 0.05))
    fork = soil + Vector((rng.uniform(-0.06, 0.06), rng.uniform(-0.06, 0.06), height * 0.16))
    tube(soil, fork, 0.06, 0.045)
    nl = rng.randint(3, 5)
    for k in range(nl):
        ang = 2 * math.pi * k / nl + rng.uniform(-0.4, 0.4)
        # limbs reach mostly sideways along the wall (x), a little toward/away from it (y)
        dvec = Vector((math.cos(ang), math.sin(ang) * 0.45, rng.uniform(0.45, 1.1)))
        limb(fork, dvec, spread * rng.uniform(0.42, 0.55), 0.026, 2, 0.08)

    wood = bpy.data.meshes.new(name + "_wood")
    bm.to_mesh(wood)
    bm.free()
    wood.materials.append(mats["bark"])
    new_obj(name + "_wood", wood, root)

    bm = bmesh.new()
    tint = bm.verts.layers.float.new("tint")

    def quad(c, rot, pts, mi, tv):
        vs = [bm.verts.new(c + (rot @ q.to_4d()).xyz) for q in pts]
        f = bm.faces.new(vs)
        f.material_index = mi
        for v in vs:
            v[tint] = tv

    for c in clusters:                     # a cluster: 6-10 papery bracts, 3-4 cm each
        tv = rng.uniform(0.7, 1.2)
        for _ in range(rng.randint(7, 12)):
            rot = Matrix.Rotation(rng.uniform(0, 6.28), 4, "Z") @ Matrix.Rotation(rng.uniform(0, 3.14), 4, "X")
            sz = rng.uniform(0.03, 0.045)
            off = Vector((rng.gauss(0, 0.045), rng.gauss(0, 0.045), rng.gauss(0, 0.04)))
            quad(c + off, rot, [Vector((0, 0, 0)), Vector((sz * 0.55, sz * 0.15, sz * 0.8)), Vector((0, 0, sz * 1.3)),
                                Vector((-sz * 0.55, sz * 0.15, sz * 0.8))], 0, tv)
    for c in leaves:
        rot = Matrix.Rotation(rng.uniform(0, 6.28), 4, "Z") @ Matrix.Rotation(rng.uniform(0.2, 1.4), 4, "X")
        sz = rng.uniform(0.04, 0.06)
        quad(c, rot, [Vector((0, 0, 0)), Vector((sz * 0.3, 0, sz * 0.5)), Vector((0, 0, sz)),
                      Vector((-sz * 0.3, 0, sz * 0.5))], 1, rng.uniform(0.7, 1.2))
    me = bpy.data.meshes.new(name + "_foliage")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mats["bract_" + colour])
    me.materials.append(mats["leaf"])
    new_obj(name + "_foliage", me, root)


def mat_foliage(name, rgb, translucent=0.35):
    mat = bpy.data.materials.new(name)
    nt, bsdf = nodes_of(mat)
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "tint"
    mul = nt.nodes.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    mul.inputs[6].default_value = (*rgb, 1)
    nt.links.new(attr.outputs["Fac"], mul.inputs[7])
    nt.links.new(mul.outputs[2], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.55
    # thin papery bracts/leaves let light through
    if "Subsurface Weight" in bsdf.inputs:
        pass
    trans = nt.nodes.new("ShaderNodeBsdfTranslucent")
    nt.links.new(mul.outputs[2], trans.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = translucent
    out = [n for n in nt.nodes if n.bl_idname == "ShaderNodeOutputMaterial"][0]
    nt.links.new(bsdf.outputs[0], mix.inputs[1])
    nt.links.new(trans.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs[0])
    return mat


def build_turbine(root, mats):
    t = M["turbine"]
    top = M["body"]["top"]
    box("turbine_pole", (t["x"] - 0.03, t["x"] + 0.03), (t["y"] - 0.03, t["y"] + 0.03), (top, top + t["pole"]),
        mats["steel"], root)
    hub = Vector((t["x"], t["y"] - 0.1, top + t["pole"]))
    box("turbine_nacelle", (t["x"] - 0.06, t["x"] + 0.06), (t["y"] - 0.15, t["y"] + 0.25), (hub.z - 0.06, hub.z + 0.06),
        mats["steel"], root)
    for k in range(3):
        a = math.radians(90 + k * 120 + 17)
        me = bpy.data.meshes.new(f"blade{k}")
        bm = bmesh.new()
        r = t["rotor_d"] / 2
        d = Vector((math.cos(a), 0, math.sin(a)))
        perp = Vector((-math.sin(a), 0, math.cos(a)))
        c = hub + Vector((0, -0.18, 0))
        vs = [bm.verts.new(c + perp * 0.04), bm.verts.new(c + d * r + perp * 0.015),
              bm.verts.new(c + d * r - perp * 0.01), bm.verts.new(c - perp * 0.03)]
        bm.faces.new(vs)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mats["steel"])
        new_obj(f"blade{k}", me, root)


def build_context(mats, origin_local_to_world):
    """Neighbouring blocks as simple granite masses (not detailed yet), plus the ground."""
    ground = bpy.data.meshes.new("ground")
    bm = bmesh.new()
    s = 140
    vs = [bm.verts.new(c) for c in ((-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0))]
    bm.faces.new(vs)
    bm.to_mesh(ground)
    bm.free()
    ground.materials.append(mats["paving"])
    new_obj("ground", ground)
    for n in ("013", "010", "014", "026", "112", "097"):
        try:
            fp = footprint_by_number(n)
        except SystemExit:
            continue
        prism(f"ctx_{n}", fp["poly"], -0.5, 10.6 if fp["area"] > 150 else 3.5, mats["granite_ctx"])


def build_tree(root, rng):
    t = M["tree"]
    coll = import_asset("island_tree_01", "island_tree_01_LOD1", kind="collections")
    inst = bpy.data.objects.new("tree", None)
    inst.instance_type = "COLLECTION"
    inst.instance_collection = coll
    bpy.context.scene.collection.objects.link(inst)
    # measure the tree's native height from its objects
    zs = [(o.matrix_world @ Vector(c)).z for o in coll.all_objects if o.type == "MESH" for c in o.bound_box]
    h = (max(zs) - min(zs)) if zs else 8.0
    inst.parent = root
    inst.location = (t["x"], t["y"], 0)
    inst.scale = (t["h"] / h,) * 3
    inst.rotation_euler = (0, 0, rng.uniform(0, 6.28))


# ------------------------------------------------------------------ camera from the calibrated photo
def photo_camera(root):
    ph = M["photo"]
    c = json.loads((CAL / f"{ph['calib']}.json").read_text())
    W, H = c["size"]
    R = c["R_wall_to_frontal"]
    K = c["K"]
    Hf = c["H_photo_to_rect"]
    # principal point of the virtual frontal camera in the rectified image (see calibrate_photo.py)
    import numpy as np
    Kn, Rn, Hfn = np.array(K), np.array(R), np.array(Hf)
    Hr = Kn @ Rn @ np.linalg.inv(Kn)
    ST = Hfn @ np.linalg.inv(Hr)
    pp = ST @ np.array([W / 2, H / 2, 1.0])
    pp = pp[:2] / pp[2]
    k = c["rect_size"][0] / ph["rect_preview_w"]
    pp_prev = pp / k
    f_prev = c["focal_px"] * ST[0, 0] / k
    s_c = (pp_prev[0] - ph["corner_x"]) / ph["px_per_m"]
    eye = (ph["base_y"] - pp_prev[1]) / ph["px_per_m"]
    D = f_prev / ph["px_per_m"]
    # camera axes: cam->wall rows (s, up, normal), wall->local (x=s, y=-normal, z=up)
    Mw = np.array([Rn[0], -Rn[1], -Rn[2]])            # rows: wall axes expressed in camera coords
    cam_to_wall = Mw                                    # v_wall = Mw @ v_cam
    L = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])
    C = L @ cam_to_wall
    cols = [C @ np.array([1, 0, 0]), C @ np.array([0, -1, 0]), C @ np.array([0, 0, -1])]
    rot = Matrix([[cols[j][i] for j in range(3)] for i in range(3)])
    cam = bpy.data.cameras.new("photo_cam")
    cam.sensor_fit = "HORIZONTAL"
    cam.sensor_width = 36
    cam.lens = c["focal_px"] / W * 36
    cam.clip_start = 0.1
    cam.clip_end = 2000
    o = bpy.data.objects.new("photo_cam", cam)
    bpy.context.scene.collection.objects.link(o)
    o.parent = root
    o.matrix_parent_inverse = Matrix.Identity(4)
    o.matrix_basis = Matrix.Translation((s_c, -D, eye)) @ rot.to_4x4()
    print(f"photo camera: {s_c:.2f} m along the wall, {D:.2f} m out, eye {eye:.2f} m, lens {cam.lens:.1f} mm")
    return o, (W, H)


def view_camera(root, view):
    cam = bpy.data.cameras.new(view)
    o = bpy.data.objects.new(view, cam)
    bpy.context.scene.collection.objects.link(o)
    o.parent = root
    if view == "hero":
        # stays on what the photos show: the mural wall, the tower and the bench, from a little further back
        cam.lens = 20
        loc, target = Vector((-1.6, -14.0, 1.5)), Vector((4.6, 0.0, 4.4))
    else:
        cam.lens = 30
        loc, target = Vector((-28.0, -40.0, 30.0)), Vector((8.0, 6.0, 4.0))
    o.location = loc
    o.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
    cam.clip_end = 3000
    return o


# ------------------------------------------------------------------ world, sun, render
def setup_world(az, el):
    sc = bpy.context.scene
    nt = sc.world.node_tree
    bg = [n for n in nt.nodes if n.bl_idname == "ShaderNodeBackground"][0]
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_elevation = math.radians(el)
    sky.sun_rotation = math.radians(az)          # this Blender: rotation = compass azimuth (+Y north, +X east)
    sky.sun_disc = False                          # the sun lamp below gives the direct light and sharp shadows
    sky.altitude = 850
    sky.air_density = 1.0
    sky.aerosol_density = 0.15                    # clean winter air: deep blue sky in the photo
    sky.ozone_density = 1.5
    # lighting uses the physical sky; the camera sees a deeper, graded copy of it (the photo's sky is a saturated
    # winter blue that a phone camera renders darker than the sky's real brightness)
    grade = nt.nodes.new("ShaderNodeHueSaturation")
    grade.inputs["Hue"].default_value = 0.53
    grade.inputs["Saturation"].default_value = 1.5
    grade.inputs["Value"].default_value = 0.74
    nt.links.new(sky.outputs[0], grade.inputs["Color"])
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Factor"])
    nt.links.new(sky.outputs[0], mix.inputs[6])
    nt.links.new(grade.outputs[0], mix.inputs[7])
    nt.links.new(mix.outputs[2], bg.inputs[0])
    bg.inputs["Strength"].default_value = 0.22
    sun = bpy.data.lights.new("sun", "SUN")
    # low sun is warmer and weaker (more air in the way)
    t = min(max((32 - el) / 24, 0.0), 1.0)
    sun.energy = 5.5 * (1 - 0.3 * t)
    sun.angle = math.radians(0.53)
    sun.color = (1.0, 0.92 - 0.2 * t, 0.82 - 0.34 * t)
    o = bpy.data.objects.new("sun", sun)
    sc.collection.objects.link(o)
    d = Vector((math.sin(math.radians(az)) * math.cos(math.radians(el)),
                math.cos(math.radians(az)) * math.cos(math.radians(el)), math.sin(math.radians(el))))
    o.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    print(f"sun: azimuth {az:.1f}, elevation {el:.1f}")


def setup_render(a, size):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            for d in prefs.devices:
                d.use = d.type == kind
            sc.cycles.device = "GPU"
            break
        except Exception:
            continue
    sc.cycles.samples = a.samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 8
    sc.cycles.blur_glossy = 0.5
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.resolution_percentage = a.pct
    sc.view_settings.view_transform = "AgX"
    try:
        sc.view_settings.look = "AgX - Punchy"
    except TypeError:
        pass
    sc.view_settings.exposure = -0.9
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 92


def main():
    a = args()
    rng = random.Random(6)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)

    fp = footprint(M["footprint_id"])
    # local frame from the footprint: origin at the south face's west corner, x along the south face
    poly = [Vector((p[0], p[1])) for p in fp["poly"]]
    i_sw = min(range(len(poly)), key=lambda i: poly[i].x + poly[i].y * 0.3)
    p3 = poly[i_sw]
    # south face = edge from the SW corner whose far end is to the east
    cand = [poly[(i_sw + 1) % len(poly)], poly[i_sw - 1]]
    p0 = max(cand, key=lambda p: p.x)
    u = (p0 - p3).normalized()
    theta = math.atan2(u.y, u.x)
    root = bpy.data.objects.new("Block6", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (p3.x, p3.y, 0)
    root.rotation_euler = (0, 0, theta)
    to_world = root.matrix_basis.copy()
    to_local_m = to_world.inverted()

    def to_local(p):
        v = to_local_m @ Vector((p[0], p[1], 0))
        return (v.x, v.y)

    mats = {
        "granite": mat_granite(),
        "granite_ctx": mat_granite("granite_ctx", joints=False),
        "dark_granite": mat_granite("dark_granite", value=0.33, rough=0.22, joints=False),
        "coping": mat_image_pbr("coping", "brushed_concrete", "brushed_concrete", 1.0, sat=0.3, value=1.35),
        "roof": mat_image_pbr("roof", "concrete_floor_worn_001", "concrete_floor_worn_001", 3.0, sat=0.4),
        "strip": mat_strip(),
        "rubble": mat_image_pbr("rubble", "stone_wall", "stone_wall", 1.6, sat=0.55, value=1.15),
        "paving": mat_image_pbr("paving", "patterned_paving", "patterned_paving", 2.0, sat=0.15, value=1.05),
        "soil": mat_plain("soil", (0.09, 0.07, 0.05), rough=0.95),
        "groove": mat_plain("groove", (0.03, 0.03, 0.03), rough=0.9),
        "glass": mat_plain("glass", (0.015, 0.017, 0.02), rough=0.12, spec=0.5),
        "frame": mat_plain("frame", (0.06, 0.06, 0.065), rough=0.4, metal=0.6),
        "steel": mat_plain("steel", (0.08, 0.08, 0.085), rough=0.6, metal=0.0),
        "bark": mat_plain("bark", (0.16, 0.11, 0.08), rough=0.85),
        "leaf": mat_foliage("leaf", (0.06, 0.16, 0.03), 0.3),
        "bract_crimson": mat_foliage("bract_crimson", (0.55, 0.01, 0.08), 0.4),
        "bract_magenta": mat_foliage("bract_magenta", (0.72, 0.06, 0.30), 0.4),
    }
    build_block6(root, mats)
    build_tower(root, mats, to_local)
    build_bed(root, mats)
    build_pots(root, mats, rng)
    build_turbine(root, mats)
    if a.export:                 # the web twin has its own ground, trees and neighbours
        export_web(a.export)
        return
    build_tree(root, rng)
    build_context(mats, to_world)

    az, el = sun_position(a.time)
    setup_world(az, el)
    if a.view == "photo":
        cam, size = photo_camera(root)
    else:
        cam, size = view_camera(root, a.view), (2560, 1440)
    bpy.context.scene.camera = cam
    setup_render(a, size)
    if a.save:
        bpy.ops.wm.save_as_mainfile(filepath=a.save)
    out = a.out or str(E / "renders" / f"block6_{a.view}.jpg")
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    bpy.context.scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    print("rendered", out)


main()
