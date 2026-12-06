import * as THREE from 'three';
import { loadAll, mergeOverrides, Terrain, combinedGraph, emptyOverrides } from './geo.js';
import { createScene, isMobile } from './scene.js';
import { buildTerrain, buildRoads, buildBoundaryWall, buildTrees, buildExtraPaths } from './world.js';
import { buildBuildings, buildingTop } from './buildings.js';
import { Labels } from './labels.js';
import { RouteLayer } from './route3d.js';
import { PathGraph } from './route.js';
import { UI } from './ui.js';
import { Walker } from './walk.js';
import { fetchWeather, Rain } from './weather.js';
import { Landmarks } from './landmarks.js';
import { LiveFeed } from './live.js';
import { Staff } from './staff.js';
import { prepareGround, loadSatellite, SAT_ATTRIB } from './satellite.js';
import { loadModels } from './models.js';
import { buildSatTrees } from './satTrees.js';

const loader = document.getElementById('loader');
const loaderText = document.getElementById('loader-text');

function heroAzimuth(terrain) {
  // look from the valley towards the highest ridge in the horizon ring, so the
  // first view has the campus in front of the mountains like the photos do
  const f = terrain.far;
  let best = -Infinity, be = 0, bn = 1;
  for (let j = 0; j < f.h; j++) for (let i = 0; i < f.w; i++) {
    const e = f.e0 + i * f.cell, n = f.n0 + j * f.cell, d = Math.hypot(e, n);
    if (d < 2500 || d > 13000) continue;
    const v = f.v[j * f.w + i] - d * 0.03;
    if (v > best) { best = v; be = e; bn = n; }
  }
  // OrbitControls azimuth: theta measured from +z towards +x; camera sits opposite the ridge
  return Math.atan2(-be, bn);
}

async function boot() {
  if (window.__twinStop) return; // the guard in index.html already explained why the app can't run here
  loaderText.textContent = 'Loading map, terrain and footprints…';
  const data = await loadAll();
  const terrain = new Terrain(data.terrainDoc);
  terrain.near.smooth(2, 2);   // flatten the elevation data's lumps before anything samples the ground
  const ground0 = data.geo.meta.groundAtOrigin;
  const yAt = (e, n) => terrain.at(e, n) - ground0;
  const origin = data.geo.meta.origin;

  loaderText.textContent = 'Raising the buildings…';
  const app = createScene(document.getElementById('stage'), { origin, yAt });
  const world = new THREE.Group();
  world.name = 'world';
  app.scene.add(world);

  const ctx = { overrides: data.overrides || emptyOverrides(), geo: null, B: null, graph: null, gate: null };
  ctx.geo = mergeOverrides(data.geo, ctx.overrides);

  const { nearMesh, farMesh } = buildTerrain(terrain, ctx.geo, ground0);
  world.add(nearMesh, farMesh);
  const roads = buildRoads(ctx.geo, yAt);
  if (roads) world.add(roads);
  world.add(buildBoundaryWall(ctx.geo.boundary, yAt));
  const trees = buildTrees(ctx.geo, terrain, ground0, { budget: isMobile ? 3500 : 8000 });
  world.add(trees);

  // real satellite ground (streamed live, never stored); ?sat=0 keeps the drawn ground
  let satJob = null;
  if (new URLSearchParams(location.search).get('sat') !== '0') {
    const bbox = (m) => { m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox; return [b.min.x, -b.max.z, b.max.x, -b.min.z]; };
    const U = prepareGround(nearMesh.material);   // near and far share one ground material
    ctx.sat = U;
    let first = true;
    satJob = loadSatellite({
      U, origin, nearBox: bbox(nearMesh), farBox: bbox(farMesh),
      onProgress: (n) => { loaderText.textContent = `Laying satellite imagery… ${n} tiles`; },
      onLayer: (name, layer) => {
        if (name === 'Lo') return;
        ctx.satRoof = { ...ctx.satRoof, [name]: layer };
        applySatRoofs();
        // real trees where the sharp campus imagery shows crowns (?sattrees=0 turns them off)
        if (name === 'Hi' && new URLSearchParams(location.search).get('sattrees') !== '0') {
          const t0 = performance.now();
          const st = buildSatTrees(layer, ctx.geo, yAt, { max: isMobile ? 3000 : 9000 });
          if (st) { world.add(st); ctx.satTrees = st; console.info(`satellite trees: ${st.userData.count} in ${Math.round(performance.now() - t0)} ms`); }
        }
        if (!first) return;
        first = false;
        trees.visible = false;   // the imagery shows the real canopy; the drawn trees only hide it
        if (roads) roads.visible = false;   // the imagery shows the real roads; drawn ribbons read as floating slabs
        const at = document.getElementById('attrib');
        if (at) at.textContent = `${SAT_ATTRIB} · ${at.textContent}`;
      },
    });
  }

  const labels = new Labels(app.scene, app.camera, (ref) => ui.go(ref.poly ? `#/b/${ref.key}` : `#/p/${ref.key}`));
  const routeLayer = new RouteLayer(app.scene, yAt);
  const landmarks = new Landmarks(world);
  const walker = new Walker(app, {
    yAt, buildings: [], hint: document.getElementById('walk-hint'), joystick: document.getElementById('joystick'),
  });

  function resolveGate(geo) {
    const manual = geo.pois.find(p => p.manual && p.kind === 'gate' && /main/i.test(p.name || ''))
      || geo.pois.find(p => p.manual && p.kind === 'gate');
    if (manual) return { ...manual, key: 'main-gate' };
    const c = data.geo.gateCandidates?.[0];
    return c ? { id: 'gate-est', name: 'Main gate (estimated)', kind: 'gate', at: c.at, key: 'main-gate', estimated: true } : null;
  }

  function placeLabels() {
    labels.clear();
    for (const b of ctx.B.list) {
      if (!b.name) continue;
      const pos = buildingTop(b).add(new THREE.Vector3(0, 2.5, 0));
      labels.add({ text: b.name, pos, kind: b.onCampus ? 'campus' : 'ctx', ref: b, key: b.key });
    }
    const named = new Set(ctx.B.list.filter(b => b.name).map(b => b.name.toLowerCase()));
    for (const p of ctx.geo.pois) {
      if (!p.name || named.has(p.name.toLowerCase()) || !p.key) continue;
      labels.add({ text: p.name, pos: new THREE.Vector3(p.at[0], yAt(...p.at) + 4, -p.at[1]), kind: 'poi', ref: p, key: p.key });
    }
    if (ctx.gate) {
      labels.add({ text: ctx.gate.estimated ? 'Main gate (est.)' : ctx.gate.name, kind: 'pin', ref: ctx.gate, key: 'main-gate',
        pos: new THREE.Vector3(ctx.gate.at[0], yAt(...ctx.gate.at) + 5, -ctx.gate.at[1]) });
    }
    labels.update(true);
  }

  /** Real rooftops from the satellite texture (once it has loaded). */
  function applySatRoofs() {
    if (!ctx.satRoof || !ctx.B) return;
    const U = ctx.B.uniforms;
    for (const [name, i] of [['Hi', ''], ['Mid', '2']]) {
      const l = ctx.satRoof[name];
      if (!l) continue;
      U[`uSatRoof${i}`].value = l.tex;
      U[`uSatXf${i}`].value.copy(l.xf);
      U[`uSatRoofOn${i}`].value = 1;
    }
  }

  /** (Re)build everything that depends on the overrides. The editor calls this after each edit. */
  let extraPaths = null;
  function rebuild(overrides = ctx.overrides) {
    ctx.overrides = overrides;
    ctx.geo = mergeOverrides(data.geo, overrides);
    if (ctx.B) {
      world.remove(ctx.B.group);
      ctx.B.group.traverse(o => o.geometry?.dispose());
    }
    const prevSel = ctx.B?.uniforms;
    ctx.B = buildBuildings(ctx.geo.buildings, terrain, ground0);
    if (prevSel) for (const k of ['uNight', 'uEdit']) ctx.B.uniforms[k].value = prevSel[k].value;
    applySatRoofs();
    ctx.staff?.reapply();   // keep the staff energy colours after an editor rebuild
    ctx.models?.reapply();  // keep model-replaced blocks hidden
    world.add(ctx.B.group);
    const g = combinedGraph(ctx.geo);
    ctx.graph = new PathGraph(g.nodes, g.edges);
    if (extraPaths) { world.remove(extraPaths); extraPaths.geometry.dispose(); }
    extraPaths = buildExtraPaths(g, data.geo.graph.edges.length, yAt);
    if (extraPaths) world.add(extraPaths);
    ctx.gate = resolveGate(ctx.geo);
    landmarks.update(ctx.geo, ctx.gate, g, yAt);
    walker.setBuildings(ctx.B.list);
    if (ui) {
      Object.assign(ui, { B: ctx.B, geo: ctx.geo, graph: ctx.graph, gate: ctx.gate });
      ui.searchIdx = ui.makeIndex();
    }
    placeLabels();
    return ctx;
  }

  let ui = null;
  rebuild();
  // optional backend feed (backend/ on :8000 via serve.mjs); the twin works without it
  const live = new LiveFeed();
  ui = new UI({ app, B: ctx.B, labels, routeLayer, geo: ctx.geo, graph: ctx.graph, yAt, walker, gate: ctx.gate, live });
  live.start();
  // staff mode: sign in to the backend for energy colours, charts and alerts (this PC only)
  ctx.staff = new Staff({ ui, getB: () => ctx.B });
  ui.staff = ctx.staff;
  ui.searchIdx = ui.makeIndex();
  placeLabels();

  // --- editor (localhost only, loaded on demand) ---
  let editor = null;
  ui.onEdit = async (on) => {
    if (on && !editor) {
      const mod = await import('./editor.js');
      editor = new mod.Editor({ app, ctx, ui, labels, terrain, ground0, yAt, rebuild, nearMesh, baseGeo: data.geo });
    }
    editor?.setActive(on);
  };

  // --- live layer ---
  const rain = new Rain(app.scene, isMobile ? 2500 : 6000);
  fetchWeather(origin.lat, origin.lon).then((w) => {
    app.setWeather(w);
    rain.intensity = w.rain;
    const t = w.temp != null ? `${w.temp}°C · ` : '';
    document.getElementById('wx-text').textContent = `${t}${w.label} · Bidholi`;
    if (w.offline) document.querySelector('#live-chip .dot').style.background = '#9ba5ae';
  });

  app.onFrame((dt, now) => {
    ctx.B.uniforms.uTime.value = now / 1000;
    ctx.B.uniforms.uNight.value = app.state.night;
    labels.update();
    routeLayer.frame(dt, now);
    walker.frame(dt);
    rain.frame(dt, app.camera);
  });

  // --- first view ---
  const t0 = new THREE.Vector3(0, yAt(0, 0) + 40, 0);
  app.controls.target.copy(t0);
  const az = heroAzimuth(terrain);
  // low, near-horizontal camera so the ridge and sky fill the top of the frame like the campus photos
  const sph = new THREE.Spherical(isMobile ? 900 : 700, 1.3, az);
  app.camera.position.copy(t0).add(new THREE.Vector3().setFromSpherical(sph));
  app.camera.lookAt(t0);
  // detailed block models (Block 6 from Blender) replace their boxes; ?models=0 shows the boxes
  if (new URLSearchParams(location.search).get('models') !== '0') {
    loaderText.textContent = 'Placing detailed block models…';
    ctx.models = await loadModels(app.scene, () => ctx.B).catch((e) => { console.warn('models:', e.message); return null; });
  }
  // wait for the imagery (at most 15 s) so the first view is the real ground
  if (satJob) await Promise.race([satJob, new Promise(r => setTimeout(r, 15000))]);
  app.start();
  ui.mode = 'orbit';
  if (location.hash.startsWith('#/edit')) ui.setMode('edit');
  else ui.route();

  // two frames so the first real render is on screen before revealing
  requestAnimationFrame(() => requestAnimationFrame(() => {
    loader.classList.add('done');
    document.body.dataset.ready = '1';
    setTimeout(() => loader.remove(), 600);
  }));
  window.__twin = { app, ctx, ui, labels, landmarks, rebuild, trees: trees.userData.count };
}

boot().catch((e) => {
  console.error(e);
  loader.classList.add('error');
  loaderText.textContent = `Could not build the campus: ${e.message}`;
});
