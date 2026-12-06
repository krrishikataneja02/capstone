// Live Bidholi weather from Open-Meteo (free, no key) and the rain effect.
// ?wx=clear|cloudy|fog|rain|storm forces a state for testing/screenshots.
import * as THREE from 'three';

const CODES = {
  0: ['Clear', 'clear'], 1: ['Mostly clear', 'clear'], 2: ['Partly cloudy', 'cloudy'], 3: ['Overcast', 'cloudy'],
  45: ['Fog', 'fog'], 48: ['Fog', 'fog'], 51: ['Light drizzle', 'rain'], 53: ['Drizzle', 'rain'], 55: ['Drizzle', 'rain'],
  61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'rain'], 66: ['Freezing rain', 'rain'], 67: ['Freezing rain', 'rain'],
  71: ['Snow', 'cloudy'], 73: ['Snow', 'cloudy'], 75: ['Snow', 'cloudy'], 80: ['Showers', 'rain'], 81: ['Showers', 'rain'],
  82: ['Heavy showers', 'rain'], 95: ['Thunderstorm', 'storm'], 96: ['Thunderstorm', 'storm'], 99: ['Thunderstorm', 'storm'],
};

const PRESETS = {
  clear: { cloud: 0.1, fog: 0, rain: 0, storm: 0 },
  cloudy: { cloud: 0.75, fog: 0.05, rain: 0, storm: 0 },
  fog: { cloud: 0.6, fog: 1, rain: 0, storm: 0 },
  rain: { cloud: 0.9, fog: 0.15, rain: 1, storm: 0 },
  storm: { cloud: 1, fog: 0.2, rain: 1, storm: 1 },
};

export async function fetchWeather(lat, lon) {
  const forced = new URLSearchParams(location.search).get('wx');
  if (forced && PRESETS[forced]) return { label: forced[0].toUpperCase() + forced.slice(1) + ' (preview)', temp: null, ...PRESETS[forced], forced: true };
  const cacheKey = 'upes-twin-wx';
  try {
    const c = JSON.parse(sessionStorage.getItem(cacheKey) || 'null');
    if (c && Date.now() - c.t < 10 * 60000) return c.v;
  } catch { /* storage blocked */ }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,cloud_cover,precipitation&timezone=Asia%2FKolkata`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    const j = await r.json();
    const cur = j.current;
    const [label, kind] = CODES[cur.weather_code] || ['—', 'clear'];
    const v = { label, temp: Math.round(cur.temperature_2m), ...PRESETS[kind], cloud: Math.max(PRESETS[kind].cloud, (cur.cloud_cover ?? 0) / 100) };
    try { sessionStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), v })); } catch { /* ignore */ }
    return v;
  } catch {
    return { label: 'Weather offline', temp: null, ...PRESETS.clear, offline: true };
  } finally {
    clearTimeout(timer);
  }
}

/** Rain streaks in a box that follows the camera. Cheap: one LineSegments. */
export class Rain {
  constructor(scene, count = 5000) {
    this.count = count;
    const pos = new Float32Array(count * 6);
    this.seed = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.seed[i * 3] = (Math.random() - 0.5) * 160;
      this.seed[i * 3 + 1] = Math.random() * 80;
      this.seed[i * 3 + 2] = (Math.random() - 0.5) * 160;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.mesh = new THREE.LineSegments(this.geo, new THREE.LineBasicMaterial({ color: 0xaebdcc, transparent: true, opacity: 0.45, fog: true }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.t = 0;
  }
  set intensity(v) { this.mesh.visible = v > 0.01; this.mesh.material.opacity = 0.45 * v; }
  frame(dt, camera) {
    if (!this.mesh.visible) return;
    this.t += dt;
    const p = this.geo.attributes.position.array, c = camera.position;
    for (let i = 0; i < this.count; i++) {
      const sx = this.seed[i * 3], sz = this.seed[i * 3 + 2];
      const y = 80 - ((this.seed[i * 3 + 1] + this.t * 28) % 80);
      const x = c.x + sx, z = c.z + sz, yy = c.y - 30 + y;
      p[i * 6] = x; p[i * 6 + 1] = yy; p[i * 6 + 2] = z;
      p[i * 6 + 3] = x + 0.12; p[i * 6 + 4] = yy - 1.4; p[i * 6 + 5] = z;
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}
