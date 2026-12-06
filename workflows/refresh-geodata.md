# Workflow: refresh the campus geodata

**Objective:** regenerate `web/data/geo.generated.json` and `web/data/terrain.json` from upstream map data without
losing any human labels.

**When:** a new Overture release lands (monthly), someone improves OSM around Bidholi, or the bbox/origin in
`tools/config.py` changes.

**Required inputs:** internet access and Python with `tools/requirements.txt` installed. No API keys.

## Steps (run inside `tools/`)
1. `python fetch_osm.py`: Overpass gives the boundary, roads, POIs and land use, saved to `.tmp/osm.json`. It prints
   counts per tag, and the boundary way 321638232 must be present.
2. `python fetch_buildings.py`: Overture footprints for the context bbox, saved to `.tmp/buildings.geojson`. It is slow
   (minutes) and RAM-heavy (~1.5 GB) because it reads cloud parquet. Expect roughly 900 buildings
   (Microsoft + Google + OSM).
3. `python fetch_terrain.py`: Terrarium tiles, cached in `.tmp/tiles/`, written to `web/data/terrain.json`. The near
   grid covers 752–982 m and the far grid 463–2432 m.
4. `python build_geo.py`: merge, project, dedupe, terrain zones and gate candidates, written to
   `web/data/geo.generated.json`.
5. `python preview_geo.py --campus`: open `.tmp/preview-campus.png` and check the footprints sit inside the dashed
   boundary.
6. Open the app and confirm the editor's labels are still attached (status line: "N/129 named").

## Edge cases
- **Overpass 429/504:** the tool already rotates three mirrors. Wait a minute and retry.
- **Footprint ids changed between Overture releases:** overrides re-attach by their stored `anchor` point
  (`mergeOverrides` in `web/js/geo.js`). A label that lands on the wrong building means the footprint itself moved, so
  fix it in the editor.
- **On-campus count changed:** the `#n` numbers in the editor shift, because they index the generated order. Re-run
  `preview_geo.py --campus` before talking about numbers.
- **Wikimedia 429** in `fetch_reference_images.py`: it backs off automatically. Re-running only downloads missing files.

## Cost reference
Free. The full refresh takes about 5–10 minutes, mostly the Overture read.
