# blender/: photoreal blocks in Blender

The web twin is for search, directions and live data. This folder makes the **presentation-quality** version: each
block built in Blender from the real footprint, measurements taken on a calibrated photo, and materials cut from our
own photos. It is rendered with Cycles under the real Dehradun sun.

**Status (2026-12-06): Block 6 done to "photo-match" quality.** Its photographed south face matches the photo from
the same camera pose. Faces nobody has photographed yet are simple massing.

## Where things live

| What | Where | Why there |
|---|---|---|
| Scripts and measurements | `upes-twin/blender/` (this folder) | small, versioned |
| Blender 5.3 (portable) | `E:\upes-blender\app\blender-5.3.0-windows-x64\blender.exe` | 400 MB, kept off OneDrive |
| Downloaded assets (Poly Haven, CC0) | `E:\upes-blender\assets\` | ~200 MB, re-downloadable |
| Textures made from our photos, mural cut-outs | `E:\upes-blender\textures\` | regenerable |
| Photo calibrations | `E:\upes-blender\calib\` | regenerable |
| Renders and the .blend scene | `E:\upes-blender\renders\`, `E:\upes-blender\block6.blend` | outputs |
| Original photos (full resolution) | `E:\upes-photos\2026-12-01-campus-drive\` | contain people; never shipped |

## The pipeline (run in this order)

```
python blender/fetch_assets.py                    # Poly Haven CC0: pot, tree, shrub, stone/paving/concrete textures
python blender/make_materials.py                  # granite aggregate + strip stone, from IMG_5119 / IMG_5116
python blender/calibrate_photo.py IMG_5119.JPG --roi 880,200,3700,2700 --out block6_side
python blender/cut_murals.py                      # murals as transparent cut-outs + their wall positions
set B=E:\upes-blender\app\blender-5.3.0-windows-x64\blender.exe
%B% -b --factory-startup --python blender/scene_block6.py -- --view photo --samples 384 --pct 50
python blender/compare.py E:\upes-blender\renders\block6_photo.jpg      # photo | render sheet
```

`scene_block6.py` options:
- `--view photo|hero|aerial`;
- `--time "YYYY-MM-DD HH:MM:SS"` (IST, moves the sun);
- `--samples N`, `--pct N` (resolution %);
- `--out PATH`;
- `--save PATH.blend`, to open the scene in Blender's window.

A test render at `--samples 64 --pct 25` takes about 30 s on the RTX 3060 (OptiX); a final one at 384/50% takes a
few minutes.

## How a block is measured (the trick that makes it match)

1. **Calibrate one straight-on photo.** The lens comes from EXIF (35 mm equivalent → focal length in pixels). OpenCV
   line detection on the panel joints gives the wall's vertical and horizontal vanishing points. From those
   `calibrate_photo.py` turns the photo into a **flat, front-on elevation** of the wall
   (`E:\upes-blender\calib\<name>_rect.jpg`).
2. **Set the scale** on the elevation from something of known size: here the 1.2 m panel joints. Then check it
   against everything else: the camera's eye height, the pots, a seated person, the tower's floor spacing. Block 6:
   100 px = 1 m on the 1600 px preview, and all of them agree.
3. **Read every height, offset and detail** off the elevation into `block6.json`, one "why" per value. Things set back
   from the wall appear smaller by a measurable factor (0.78× for the upper mass), which gives their depth.
4. **The camera pose drops out for free.** It gives the distance from the wall, the eye height and the tilt, so the
   Blender camera stands exactly where the phone was. The sun is computed for the photo's timestamp. A render from
   that camera beside the photo is the test: `compare.py`.

## What is real and what is inferred (Block 6)

| Measured from photos | Inferred (needs photos) |
|---|---|
| South mural wall: 10 m wide, coping 8.2 m, panel grid 1.2 × 0.97 m, expansion groove | West, north and east faces (plain granite for now) |
| Set-back upper mass: top 11.1 m, its dip, its 2.5 m setback | Roof (parapet, services) |
| Murals (cut from the photo, exact size and place) | The dark volume's south and east faces and its depth |
| Strip-stone tower #79: 12 m, three windows | The tower's west and north faces |
| Bench wall, paved bed, three pots + bougainvillea, sun and sky | Ground beyond the bench (paving everywhere for now) |
| Materials: granite aggregate, strip stone (from our photos) | Neighbouring blocks (plain granite masses) |

## Credits

Poly Haven (CC0): `planter_pot_clay`, `island_tree_01`, `shrub_02`, `stone_wall`, `patterned_paving`,
`brushed_concrete`, `concrete_floor_worn_001`. Everything else, including the granite, strip-stone and mural
textures, comes from our own photos.
