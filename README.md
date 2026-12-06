# Digital Twin of a University: UPES Bidholi

A digital twin of the UPES Bidholi campus ("Energy Acres", Dehradun). It combines two parts:

- **The 3D twin** (`web/`, `serve.mjs`): a geo-accurate 3D model of the campus built from OpenStreetMap, Overture
  building footprints and real terrain. Real satellite imagery is draped on the ground and rooftops (streamed live
  from Esri World Imagery, with attribution), and the walls use granite and strip-stone textures made from our own
  campus photos. Block 6 is a detailed model rebuilt in Blender from a calibrated photo (`web/models/block6.glb`,
  placed by `web/js/models.js`). It has search, walking directions, live sun and weather, and blocks labelled and
  styled from campus photos. It also contains the **role-based dashboard** (`web/dashboard.html`).
- **The backend** (`backend/`): a FastAPI service for live campus state, energy and occupancy telemetry, Random Forest
  forecasts, anomaly detection (Isolation Forest + z-score), what-if simulation and Hungarian-algorithm classroom
  optimisation. It uses JWT authentication and four roles. Its buildings *are* the 3D blocks: each one links to its footprint.

> **Unofficial student project, not affiliated with UPES.** All sensor data is simulated until real meters exist.

## Run it (Windows)

**Quickest:** double-click `start-demo.cmd`. It starts the backend and the 3D twin together and opens the browser.
`DEMO.md` is a six-minute presentation script. Or start them separately:

1. **Backend:** double-click `backend/start-backend.cmd`.
   - The first run builds a Python environment, a SQLite database and the demo accounts in `%LOCALAPPDATA%\upes-twin\`,
     outside the repo. It prints where the demo password is saved.
   - API docs are at http://127.0.0.1:8000/docs.
2. **3D twin + dashboard:** double-click `start.cmd`. It opens http://localhost:3001. The dashboard is at
   http://localhost:3001/dashboard.html.

Keep both windows open. Other operating systems run the same steps by hand:

```
cd backend
python -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
alembic upgrade head && python -m scripts.seed && uvicorn app.main:app --port 8000
# in another terminal, from the repo root (Node 18+):
node serve.mjs --open
```

MySQL works too: set `DATABASE_URL` (see `backend/.env.example`). The tests use in-memory SQLite: `cd backend && pytest`
runs 99 tests, and `npm test` at the root runs the twin's 19.

## Who sees what

| Role | Dashboard | 3D twin |
|---|---|---|
| Administrator | Live overview, energy alerts, forecasts, room optimisation (with apply), what-if simulations, free classrooms, attendance, students, campus data (CRUD), CSV import, users | Energy heat view, alerts, per-block energy chart + forecast |
| Facility manager | Live overview, energy alerts (acknowledge / resolve / dismiss), forecasts, optimisation report | Same energy view |
| Faculty | My timetable, free classrooms, attendance for my courses, students, occupancy forecasts | Public view |
| Student | My timetable, my attendance, library / hostel occupancy forecasts | Public view |

Energy data is visible to administrators and facility managers only, and the backend enforces this. The demo
accounts are `admin@`, `facilities@`, `faculty5@` and `student1@upes.ac.in`. The seed generates a random password
each run; it is never committed. The signed-in API is reachable through `serve.mjs` from the host PC only, while phones
on the LAN (`start.cmd --lan`) get the public view.

## Repository layout

```
backend/          FastAPI service (see backend/README.md, which also lists every change since the mid-term version)
web/              3D twin (index.html, js/), dashboard (dashboard.html, js/dash/), data/, textures/, vendored three.js
serve.mjs         static server + /backend proxy · start.cmd launcher
tools/            Python data tools: OpenStreetMap/Overture/terrain pipeline, blueprint (photo labelling), exports
blender/          photoreal track: Blender 5.3 + Cycles scripts that rebuild blocks from calibrated campus photos
                  (Block 6 first). See blender/README.md; large assets and renders stay outside the repo
workflows/        how-to guides: refreshing geodata, labelling the campus, the drone shoot, a photoreal Blender block
blueprint/        label sheets (labels.csv, subjects.csv, findings.json). Campus photos are kept out of git.
reference/        CC-licensed reference photos with attribution
tests/            node tests for the twin
srs/              SRS and the mid-term presentation
```

## Status against the SRS

- **Implemented:** FR-01 to FR-16, plus the role dashboards from FR-17. The dashboards are built into the twin's web
  client rather than a separate Next.js app.
- **Planned:** FR-18 (XGBoost, LSTM/GRU, autoencoder), FR-19 (LP / genetic optimisation), FR-20 (GenAI assistant;
  local Ollama proposed), FR-21 (SSO), and Issue 009 (moving from MySQL/SQLite to PostgreSQL + TimescaleDB + Neo4j).
- **Changed against the SRS:**
  - 3D visualisation is now in scope;
  - energy is limited to administrators and facility managers (this changes Table 6);
  - Issue 015 is resolved and Issue 011 is partly resolved.
  `backend/README.md` lists the details.

## Credits

Backend by Krrishika Taneja and Devansh Grover (Full Stack AI, School of Computer Science). The 3D twin, its tools
and the integration were added on top of it. Map data © OpenStreetMap contributors (ODbL) and Overture Maps; terrain
from AWS Terrain Tiles; reference photos credited in `reference/ATTRIBUTION.md`.
