// The walking route drawn in 3D: a glowing ribbon with dashes flowing towards
// the destination, plus start and end markers.
import * as THREE from 'three';
import { ribbon } from './world.js';
import { polylineLength } from './route.js';

export class RouteLayer {
  constructor(scene, yAt) {
    this.scene = scene;
    this.yAt = yAt;
    this.group = new THREE.Group();
    this.group.name = 'route';
    scene.add(this.group);
    this.uniforms = { uTime: { value: 0 } };
    this.mat = new THREE.MeshBasicMaterial({ color: 0xf2a93b, transparent: true, depthWrite: false, fog: false });
    this.mat.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.uniforms.uTime;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aS; varying float vS;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = aS;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime; varying float vS;')
        .replace('#include <color_fragment>', `#include <color_fragment>
float dash = step(0.45, fract(vS / 9.0 - uTime * 0.9));
diffuseColor.rgb = mix(diffuseColor.rgb * 0.75, vec3(1.0, 0.93, 0.75), dash);
diffuseColor.a = 0.92;`);
    };
    this.mat.customProgramCacheKey = () => 'route-v1';
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xf2a93b, transparent: true, side: THREE.DoubleSide, depthWrite: false, fog: false });
    this.startMat = new THREE.MeshBasicMaterial({ color: 0x58c27d, fog: false });
  }

  clear() {
    for (const c of [...this.group.children]) {
      c.geometry?.dispose();
      this.group.remove(c);
    }
    this.ring = null;
  }

  show(points) {
    this.clear();
    if (!points || points.length < 2) return;
    const g = ribbon(points, 2.6, this.yAt, 0.9, 2);
    if (!g) return;
    // distance along the route per vertex pair, for the flowing dashes
    const n = g.attributes.position.count, aS = new Float32Array(n), p = g.attributes.position.array;
    let s = 0;
    for (let i = 0; i < n / 2; i++) {
      if (i) {
        const a = (i - 1) * 6, b = i * 6;
        s += Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2]);
      }
      aS[i * 2] = aS[i * 2 + 1] = s;
    }
    g.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
    const mesh = new THREE.Mesh(g, this.mat);
    mesh.renderOrder = 5;
    this.group.add(mesh);

    const [ex, en] = points.at(-1), [sx, sn] = points[0];
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2, 4.4, 40), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(ex, this.yAt(ex, en) + 1.1, -en);
    this.group.add(ring);
    this.ring = ring;
    const start = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 0.6, 24), this.startMat);
    start.position.set(sx, this.yAt(sx, sn) + 1, -sn);
    this.group.add(start);
    this.length = polylineLength(points);
  }

  frame(dt, now) {
    this.uniforms.uTime.value = now / 1000;
    if (this.ring) {
      const k = (now / 1400) % 1;
      this.ring.scale.setScalar(0.7 + k * 0.9);
      this.ringMat.opacity = 1 - k;
    }
  }
}
