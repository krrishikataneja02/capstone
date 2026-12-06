// First-person walk mode. Desktop: click to capture the mouse, WASD/arrows to
// move, Shift to jog, Esc to leave. Phone: left thumb joystick, drag to look.
// Follows the terrain and slides along building walls instead of passing through.
import * as THREE from 'three';
import { pointInPolygon } from './geo.js';
import { isMobile } from './scene.js';

const EYE = 1.65;
const SPEED = 2.2, JOG = 5.5;

class PolyIndex {
  constructor(list, cell = 25) {
    this.cell = cell;
    this.map = new Map();
    for (const b of list) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const [x, y] of b.poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
      for (let i = Math.floor(minx / cell); i <= Math.floor(maxx / cell); i++)
        for (let j = Math.floor(miny / cell); j <= Math.floor(maxy / cell); j++) {
          const k = `${i},${j}`;
          if (!this.map.has(k)) this.map.set(k, []);
          this.map.get(k).push(b.poly);
        }
    }
  }
  blocked(e, n) {
    const list = this.map.get(`${Math.floor(e / this.cell)},${Math.floor(n / this.cell)}`);
    return !!list && list.some(p => pointInPolygon([e, n], p));
  }
}

export class Walker {
  constructor(app, { yAt, buildings, hint, joystick }) {
    Object.assign(this, { app, yAt, hint, joystick });
    this.index = new PolyIndex(buildings);
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this.keys = new Set();
    this.move = new THREE.Vector2();
    this.active = false;
    this.dom = app.renderer.domElement;
    this.bind();
  }

  bind() {
    addEventListener('keydown', (e) => { if (this.active && !e.target.closest('input,textarea,select')) this.keys.add(e.code); });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    this.dom.addEventListener('click', () => {
      if (this.active && !isMobile && document.pointerLockElement !== this.dom) this.dom.requestPointerLock?.();
    });
    document.addEventListener('pointerlockchange', () => this.updateHint());
    addEventListener('mousemove', (e) => {
      if (this.active && document.pointerLockElement === this.dom) this.look(e.movementX, e.movementY);
    });
    // touch look: drag anywhere outside the joystick
    let last = null;
    this.dom.addEventListener('pointerdown', (e) => { if (this.active && e.pointerType !== 'mouse') last = [e.clientX, e.clientY]; });
    this.dom.addEventListener('pointermove', (e) => {
      if (!this.active || !last || e.pointerType === 'mouse') return;
      this.look((e.clientX - last[0]) * 1.6, (e.clientY - last[1]) * 1.6);
      last = [e.clientX, e.clientY];
    });
    addEventListener('pointerup', () => { last = null; });

    const js = this.joystick, knob = js.querySelector('.knob');
    let jid = null;
    const setKnob = (x, y) => { knob.style.transform = `translate(${x}px, ${y}px)`; };
    js.addEventListener('pointerdown', (e) => { jid = e.pointerId; js.setPointerCapture(jid); e.stopPropagation(); });
    js.addEventListener('pointermove', (e) => {
      if (e.pointerId !== jid) return;
      const r = js.getBoundingClientRect();
      let x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
      const L = Math.hypot(x, y), max = r.width / 2 - 20;
      if (L > max) { x *= max / L; y *= max / L; }
      setKnob(x, y);
      this.move.set(x / max, -y / max);
    });
    const end = () => { jid = null; setKnob(0, 0); this.move.set(0, 0); };
    js.addEventListener('pointerup', end);
    js.addEventListener('pointercancel', end);
  }

  setBuildings(list) { this.index = new PolyIndex(list); }

  look(dx, dy) {
    this.euler.y -= dx * 0.0022;
    this.euler.x = Math.max(-1.35, Math.min(1.35, this.euler.x - dy * 0.0022));
    this.app.camera.quaternion.setFromEuler(this.euler);
  }

  enter(e, n, headingRad) {
    const cam = this.app.camera;
    this.saved = { pos: cam.position.clone(), target: this.app.controls.target.clone() };
    this.app.stopFlight();
    // never spawn inside a building
    for (let r = 0; this.index.blocked(e, n) && r < 60; r += 2) { e += 2; n -= 1; }
    cam.position.set(e, this.yAt(e, n) + EYE, -n);
    this.euler.set(-0.05, headingRad, 0);
    cam.quaternion.setFromEuler(this.euler);
    this.active = true;
    this.app.useControls(this);
    this.joystick.hidden = !isMobile;
    this.updateHint();
    this.hint.hidden = false;
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    if (document.pointerLockElement === this.dom) document.exitPointerLock();
    this.joystick.hidden = true;
    this.hint.hidden = true;
    const cam = this.app.camera;
    cam.position.copy(this.saved.pos);
    this.app.controls.target.copy(this.saved.target);
    cam.lookAt(this.saved.target);
    this.app.useControls(this.app.controls);
  }

  updateHint() {
    this.hint.innerHTML = isMobile
      ? 'Left thumb to walk · drag to look'
      : document.pointerLockElement === this.dom
        ? '<kbd>W A S D</kbd> walk · <kbd>Shift</kbd> jog · <kbd>Esc</kbd> release mouse'
        : 'Click the view to look around · <kbd>W A S D</kbd> walk';
  }

  frame(dt) {
    if (!this.active) return;
    const k = this.keys;
    let f = this.move.y, s = this.move.x;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
    if (!f && !s) return;
    const speed = (k.has('ShiftLeft') || k.has('ShiftRight') || Math.hypot(this.move.x, this.move.y) > 0.95) ? JOG : SPEED;
    const yaw = this.euler.y;
    // forward in scene space is -z rotated by yaw; convert to (east, north)
    const fe = -Math.sin(yaw), fn = Math.cos(yaw);
    const re = Math.cos(yaw), rn = Math.sin(yaw);
    const len = Math.hypot(f, s) || 1;
    const de = (fe * f + re * s) / len * speed * dt, dn = (fn * f + rn * s) / len * speed * dt;
    const cam = this.app.camera;
    let e = cam.position.x, n = -cam.position.z;
    if (!this.index.blocked(e + de, n)) e += de;
    if (!this.index.blocked(e, n + dn)) n += dn;
    const g = this.yAt(e, n) + EYE;
    cam.position.set(e, cam.position.y + (g - cam.position.y) * Math.min(1, dt * 10), -n);
  }
}
