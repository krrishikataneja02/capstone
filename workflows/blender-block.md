# Workflow: make one block photoreal in Blender

**Objective:** a block rendered in Blender that is hard to tell apart from a photo taken from the same spot, built
from data (footprint + measurements + photo-made materials), so the next block reuses the same tools.

**Required inputs**
- The block's footprint (it's in `web/data/geo.generated.json`; its number is in `blueprint/labels.csv`).
- Photos (full resolution, in `E:\upes-photos\<date>\`). Per face: one straight-on photo with the whole face in frame,
  taken from as far back as fits, at eye height, with no zoom. Add close-ups of each material, corners and the roof edge.
- Blender 5.3 at `E:\upes-blender\app\` and the assets (`python blender/fetch_assets.py`).

## Steps
1. **Pick the hero photo** for each face. Match labelled photos to their originals by capture time (EXIF
   DateTimeOriginal = the `taken` column in `blueprint/inbox/_photos.csv`).
2. **Materials:** if the block uses a material not yet in `E:\upes-blender\textures`, add a function to
   `make_materials.py` that builds a seamless tile from a frontal close-up. Reject joints, shadows and colour with
   masks, then use random stamps rather than a grid, so the tile shows no pattern.
3. **Calibrate:**
   - run `python blender/calibrate_photo.py <IMG>.JPG --roi <plain wall box> --out <block>_<face>`;
   - open the `_rect.jpg` and check that the verticals are vertical and the panel grid is square-on;
   - if not, tighten `--roi` to plain wall.
4. **Scale and measure:**
   - pick a known size (panel joints, a door 2.1 m, a brick course) and set `px_per_m`;
   - cross-check it with the eye height (the camera's centre point sits about 1.5–1.7 m above the ground).
   Then write every value into `blender/<block>.json` with a `why`. Mark guesses as inferred.
5. **Details:**
   - murals and signs: trace their shapes in `cut_murals.py`, since automatic masks miss dark parts;
   - windows: rectangles on the elevation;
   - things in front of the wall (pots, benches) appear larger by D/(D−d), so solve their distance from that.
6. **Build:**
   - copy `scene_block6.py` to `scene_<block>.py`, or generalise it once a second block exists. Ideally make one
     `scene_block.py` driven by the json;
   - render `--view photo --samples 64 --pct 25`;
   - run `python blender/compare.py <render> <IMG>.JPG`.
7. **Iterate on the comparison, in this order:**
   1. geometry (edges line up);
   2. the light ratio (shadow darkness);
   3. colour (wall tone, sky);
   4. vegetation and props.
   Fix each in the json or the materials, never by hand in Blender, so the build stays repeatable.
8. **Final:**
   - render `--samples 384 --pct 50`, and a `--time` variant (golden hour);
   - save the .blend with `--save`;
   - log it in `PROGRESS.md`.

## Edge cases
- **Default world:** `bpy.data.worlds.new()` renders black in this Blender build. The script reuses the factory
  scene's world, so always run with `--factory-startup`.
- **Sky node:** `sun_rotation` equals the compass azimuth (+Y north, +X east), measured by rendering a panorama.
  `sun_direction` can't be read headless.
- **Photo sky vs physical sky:** the camera sees a graded copy of the sky (deeper blue, as a phone renders it); the
  lighting uses the physical sky. This lives in `setup_world`.
- **Bash vs PowerShell:** Blender renders fine from Git Bash (unlike headless Chrome).
- **GPU memory (6 GB):** keep tree assets at LOD1 and textures at 2k. If a render runs out of memory, close Ollama
  first; it holds VRAM.

## Cost reference
Free. Blender, Poly Haven (CC0) and our own photos. Render time on the RTX 3060 laptop: about 30 s for a test and a
few minutes for a final still.
