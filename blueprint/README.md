# Campus blueprint

Everything we know about each building on the Bidholi campus, in one place: where it is, its photos and its label.
**Start by opening `index.html`** (double-click it). It shows every block with its location and photos, and has a
search box and filters ("Needs a name", "No photos yet").

## What's in here

| Path | What it is |
|---|---|
| `index.html` | the whole blueprint on one page |
| `maps/campus-map.png` | every campus building numbered. **Green** = named, **orange** = needs a name |
| `maps/zone-A1.png` … `zone-B2.png` | the campus in 4 zoomed quarters (A = north, B = south, 1 = west, 2 = east) |
| `labels.csv` | **the label sheet**: one row per building. Open it in Excel or Google Sheets |
| `blocks/012-name/` | one folder per building. The number matches the map and the twin editor's `#12` tag |
| `blocks/…/_location.png` | where that building is: the whole campus on the left, a close-up on the right |
| `blocks/…/_info.txt` | footprint id, size, zone, and a Google Maps link to the exact spot |
| `inbox/` | drop photos here if you don't want to sort them by hand |
| `reference/` | the reference photos we already had, renamed by what they show (gate, landmark, food, campus view…) |

## Adding photos

Either way works:

1. **Straight into the block's folder.** Find the number on `maps/campus-map.png` and put the photos in
   `blocks/<that number>-…/`. Any file name is fine.
2. **Into `inbox/`, with the number at the start of the name:** `12.jpg`, `#12 front.jpg`, `012-entrance.jpg`.
   A photo with no number stays in the inbox until you rename it.

Then run the build (below). Each photo is renamed to carry its label, for example `012-energy-block-01.jpg`,
`-02.jpg` and so on. Nothing is ever deleted.

Good photos to take of each block:
- the front, with the entrance;
- one corner, showing two sides;
- the roof line;
- the name board.

Use JPG or PNG; iPhone HEIC photos are kept but won't show in `index.html`. Avoid people's faces.

## A big batch of photos (e.g. from a phone or Google Drive)

Keep the full-size originals outside OneDrive, in `E:\upes-photos\<date>-<what>\`. Then:

```
python tools/import_photos.py E:\upes-photos\2026-12-01-campus-drive
```

This does three things:
- **Copies each photo into `inbox/`.** The copy is rotated upright, resized to 2048 px and stripped of its GPS data.
- **Guesses the block for each photo.** It uses the GPS position and the direction the phone was facing to find the
  first building in view. iPhone GPS is often 5–15 m off, so check each guess.
- **Writes the sorting aids:**
  - `inbox/_photos.csv`, one row per photo with its suggestion;
  - `maps/photo-positions.png`, showing where each photo was taken and which way it faced;
  - an Inbox section in `index.html`, with every photo and its suggestion.

To sort the batch:
1. In `inbox/_photos.csv`, fill the `block` column for each photo. Write a block number, `y` to accept the
   suggestion, or `skip` for photos that don't show a block.
2. Run `python tools/import_photos.py --apply`, then `python tools/build_blueprint.py`. The photos move into
   their block folders, renamed `012-name-01.jpg` and so on.

### Or: rename photos by what they show
Rename any inbox photo to say what's in it, such as `block 9 front.jpg`, `main gate.jpg` or `FOOD COURT.jpg`. Then run:

```
python tools/sort_labelled_photos.py      # add --originals E:\upes-photos\<batch> for batches imported before 2026-12-01 evening
python tools/build_blueprint.py
```

`subjects.csv` decides where each name goes:
- **Name → footprint.** Each row matches a name ("block 9") to a footprint (`001`) or to `place`. Each row also has a
  confidence level and the evidence for it, both worked out from the photos' GPS and compass heading.
- **Buildings.** Their photos move into the block folder and keep your description, for example
  `001-block-9-02--block-9-front.jpg`. The block gets a **proposed** name in `labels.csv`, shown in blue on the maps.
- **Places.** Spots that aren't one building (the ground, the gate, kiosks, bridges, paths) go to
  `places/<place>/`, with a map of where each photo was taken.
- **Fixes.** If a footprint is wrong, edit its row in `subjects.csv`, move the photos back to `inbox/`, and run it
  again.

Proposed names don't change the 3D twin until you run `apply_blueprint.py`.

## Labelling

Fill in the row for each building in `labels.csv`. Leave a cell empty to keep what the twin already has.

| Column | What to type | Example |
|---|---|---|
| `name` | the name students use | `Block 11` |
| `type` | academic, admin, hostel, food, library, sports, medical, hall, utility, other (cafe, canteen, office, auditorium… are understood too) | `academic` |
| `floors` | number of floors | `6` |
| `schools` | schools or departments inside, separated by `;` | `SoCS; SoE` |
| `facilities` | what's inside, separated by `;` | `ATM; Xerox; Library` |
| `aliases` | other names people search for, separated by `;` | `B11; Block-11` |
| `backend_code` | only if the backend should show live data for it: a short code | `B11` |
| `notes` | anything else | `Entrance faces the main road` |

Leave these columns alone; the build rewrites them: `number`, `zone`, `footprint_id`, `map_name`, `est_floors`,
`area_m2`, `photos`. (`map_name` is the name the twin already has. `est_floors` ending in `?` means the floor count
is a guess.)

**Close Excel before running the tools**, because Windows locks an open file.

## Running it

From the `upes-twin` folder:

```
python tools/build_blueprint.py          # sort the inbox, rename photos, refresh labels.csv, maps and index.html
python tools/apply_blueprint.py --dry-run   # preview what your labels will change
python tools/apply_blueprint.py          # write the labels into the twin (and backend links)
python tools/build_blueprint.py          # again: folders and photos pick up the new names
```

- `apply_blueprint.py` backs up the twin's labels to `.tmp/` before writing. It refuses bad values, such as a
  type it doesn't know or 99 floors, and lists them.
- The first build draws 129 location maps, which takes about 5 minutes. After that, it only redraws what changed.
- Labels made in the twin's editor (press E) and labels made here end up in the same place,
  `web/data/campus.overrides.json`. Both ways are fine.

The photos are for our reference. They are not published with the website.
