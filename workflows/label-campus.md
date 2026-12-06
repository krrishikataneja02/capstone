# Workflow: label the campus

**Objective:** turn anonymous satellite footprints into named, searchable buildings with floors, schools and
entrances, so search and directions work for real queries like "B11 305".

**Required inputs:** someone who knows the Bidholi layout, and the twin running. Double-click `start.cmd` and keep its
window open.

## Main path: the blueprint (photos + a spreadsheet)
1. Run `python tools/build_blueprint.py`. It creates or refreshes `blueprint/`:
   - a numbered campus map and 4 zone maps;
   - one folder per footprint (`blocks/012-name/`), each with `_location.png` and `_info.txt` (which has a Google Maps link);
   - the label sheet `labels.csv`;
   - `index.html`, which shows everything on one page.
2. Put each block's photos in its folder, or in `blueprint/inbox/` named with the number (`#12 front.jpg`). The next
   build sorts them and renames them `012-<name>-01.jpg`.
3. Fill in `blueprint/labels.csv`: name, type, floors, schools, facilities, aliases, notes, and `backend_code` if the
   backend should show live data. `blueprint/README.md` explains each column.
4. Run `python tools/apply_blueprint.py --dry-run`, then run it without `--dry-run`. It writes the editor-format
   overrides (with anchors) and `backend/twin_links.json`, and backs up the old overrides to `.tmp/`. It refuses bad
   types and floor counts and lists them.
5. Run `build_blueprint.py` again. Folders, photo names and maps pick up the new names; maps redraw only when labels
   change.
- **Edge cases:**
  - Excel locks `labels.csv` while it's open, so the tools stop and ask you to close it.
  - HEIC photos are kept but don't preview.
  - Footprint ids can change after `refresh-geodata`: labels re-attach by anchor, but rebuild the blueprint.
- **Cost:** free. The first build draws 129 location maps (about 5 min, about 28 MB in OneDrive).

### Then push the names to the backend
Run `python tools/export_backend_blocks.py`, then reseed the backend. Close its window, and in `backend/` run
`python -m scripts.seed --reset` with its venv (`%LOCALAPPDATA%\upes-twin\venv`), then start
`start-backend.cmd` again.
Every named block becomes a backend building, with rooms, simulated energy scaled to its floor area, and a link
to its 3D footprint. Re-seeding wipes the simulated history and the demo accounts; a new password is written to
`seed-logins.txt`.

## Fast path: tell Claude the numbers
1. Run `python tools/preview_geo.py --campus` and open `.tmp/preview-campus.png`, or open the editor with satellite on.
   Every campus footprint has a stable number (`#0`–`#128`).
2. Reply with lines like `#13 = Block 6, academic, 5 floors, School of Computer Science`.
3. Claude writes them into `web/data/campus.overrides.json`, keyed by footprint id with an anchor point.

## Hands-on path: the editor
1. Open `http://localhost:3001/#/edit` (or press **E**). Press **S** for the satellite underlay.
2. **Select (V):** click a numbered building, fill in name / type / floors / schools / "Also called" (aliases such as
   `B11`), then **Apply**.
   - **Set entrance:** click the ground at the main door. Routes end there instead of the nearest wall.
   - **Room numbers:** choose how the building numbers rooms ("305 = floor 3" vs "1204 = floor 1").
   - **Delete footprint:** removes sheds or duplicates (Undo restores it).
   - **Look:** walls (concrete / slate / plaster / glass), windows, roof shape and colour, and an open ground floor.
     **Add / remove stair tower** works by clicking the wall that has one. **Copy look from…** works by clicking a block
     that already looks right, which is the fast way to style repeated blocks.
3. **Point (G):** the first point placed becomes **Main Gate**, and all routes start there. Add ATMs, canteens,
   parking and bus stops as you go. A gate point gets the arch model. For the MIG-23 or the tank, place a point, set its
   type to `landmark`, choose the model, and set "Facing" to the compass direction the nose or gun points.
4. **Path (P):** draw footpaths the road data is missing. Clicks snap to existing paths within 4 m. Enter finishes.
5. **Building (B):** trace a building the satellite data missed, closing it on the first corner.
6. **Save (Ctrl+S)** writes `web/data/campus.overrides.json` directly. Unsaved edits survive a reload as a browser
   draft, and the status line offers to restore them.

## Edge cases
- **Two footprints for one building** (common for Google + Microsoft traces): keep the better one and delete the other.
- **A building outside the OSM wall that is really campus** (the hostels, newer blocks): tick "Part of the campus".
- **Not sure of a name?** Leave it blank rather than guessing. An unlabelled building is honest; a wrong label sends
  freshers to the wrong door.
- **The editor is localhost-only.** On a deployed copy, Save falls back to downloading the file.

## Cost reference
Free. Expect about an hour for all 129 campus footprints with someone who knows the campus.
