/** A race around two turnpoints to the landing field, laid out from the terrain of each site. */
import * as THREE from 'three';
import { DEG } from '../core/math';
import { sharedMaterial } from '../render/shared';
import { soaring } from './challenges';
import type { Session } from './session';
import type { World } from './world';

export interface Turnpoint {
  x: number;
  z: number;
  r: number;
  name: string;
}

export class Task {
  readonly points: Turnpoint[];
  /** Next point to reach. */
  index = 0;
  /** Seconds since take-off when the goal was reached. */
  finish: number | null = null;
  /** Length of the course, m. */
  readonly length: number;
  readonly group = new THREE.Group();
  private readonly meshes: THREE.Mesh[] = [];
  private readonly mats: THREE.RawShaderMaterial[] = [];
  private readonly geo = new THREE.CylinderGeometry(1, 1, 1, 72, 1, true).translate(0, 0.5, 0);

  constructor(private readonly world: World) {
    const { a, b, length } = layOut(world), T = world.landing, r = soaring(world.site) ? 70 : 150;
    this.length = length;
    this.points = [{ ...a, r, name: 'turnpoint 1' }, { ...b, r, name: 'turnpoint 2' }, { x: T.x, z: T.z, r: Math.min(r, 120), name: 'goal' }];
    for (const p of this.points) {
      const mat = sharedMaterial({
        vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { uBase: { value: 0 }, uTone: { value: new THREE.Vector4(1, 1, 1, 0.3) } },
      });
      const m = new THREE.Mesh(this.geo, mat);
      m.renderOrder = 4;
      this.mats.push(mat); this.meshes.push(m);
      this.group.add(m);
      m.scale.set(p.r, 2600, p.r);
      m.position.set(p.x, 0, p.z);
    }
  }

  get next() {
    return this.points[Math.min(this.index, this.points.length - 1)];
  }

  /** Distance still to fly from (x, z) through the remaining points, m. */
  remaining(x: number, z: number) {
    let d = 0;
    for (let i = this.index; i < this.points.length; i++) { const p = this.points[i]; d += Math.max(0, Math.hypot(p.x - x, p.z - z) - p.r); x = p.x; z = p.z; }
    return d;
  }

  /** Returns the name of a point that was reached just now. */
  update(s: Session): string | null {
    let hit: string | null = null;
    if (this.finish === null && s.phase === 'fly') {
      const p = this.points[this.index];
      if (Math.hypot(s.g.pos[0] - p.x, s.g.pos[2] - p.z) < p.r) {
        hit = p.name;
        this.index++;
        if (this.index === this.points.length) this.finish = s.flightTime;
      }
    }
    this.meshes.forEach((m, i) => {
      const p = this.points[i], y = this.world.heightAt(p.x, p.z), t = this.mats[i].uniforms.uTone.value as THREE.Vector4;
      m.visible = i >= this.index;
      m.position.y = y - 120;
      this.mats[i].uniforms.uBase.value = y;
      if (i === this.index) t.set(1, 0.72, 0, 0.62); else t.set(0.9, 0.95, 1, 0.26);
    });
    return hit;
  }

  dispose() {
    this.geo.dispose();
    for (const m of this.mats) m.dispose();
  }
}

/**
 * Pick two turnpoints so that the whole course can just be glided at a modest ratio with
 * room above the ground, and is as long as that allows.
 */
function layOut(world: World): { a: { x: number; z: number }; b: { x: number; z: number }; length: number } {
  const { launch: L, landing: T, site } = world, f = world.weather.coarseField!, hd = site.launch.heading * DEG;
  const H = (x: number, z: number) => { const h = f.height(x, z); return h === h ? h : world.heightAt(x, z); };
  const at = (o: { x: number; z: number }, ang: number, d: number) => ({ x: o.x + Math.sin(ang) * d, z: o.z - Math.cos(ang) * d });
  const dist = (p: { x: number; z: number }, q: { x: number; z: number }) => Math.hypot(p.x - q.x, p.z - q.z);
  if (soaring(site)) {
    // Up and down the lift band in front of the slope.
    const front = at(L, hd, 60), a = at(front, hd + Math.PI / 2, 480), b = at(front, hd - Math.PI / 2, 480);
    const swap = dist(a, T) < dist(b, T) ? [b, a] : [a, b];
    return { a: swap[0], b: swap[1], length: dist(L, swap[0]) + dist(swap[0], swap[1]) + dist(swap[1], T) };
  }
  const h0 = H(L.x, L.z) + 15, drop = h0 - H(T.x, T.z), GLIDE = 7.4, budget = (drop - 130) * GLIDE;
  const clear = (p: { x: number; z: number }, q: { x: number; z: number }, s0: number, room: number) => {
    const d = dist(p, q), n = Math.ceil(d / 180);
    for (let i = 1; i <= n; i++) {
      const t = i / n, s = s0 + d * t, need = Math.min(room, s * 0.09);
      if (h0 - s / GLIDE - H(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t) < need) return false;
    }
    return true;
  };
  let best = { a: at(L, hd, dist(L, T) * 0.35), b: at(L, hd, dist(L, T) * 0.6), length: dist(L, T) }, score = -1;
  for (let i = -5; i <= 5; i++) for (const d1 of [900, 1400, 2000, 2800, 3800]) {
    const a = at(L, hd + i * 0.27, d1);
    if (!clear(L, a, 0, 80)) continue;
    for (let j = 0; j < 16; j++) for (const d2 of [900, 1400, 2000, 2800, 3800]) {
      const b = at(a, (j / 16) * 2 * Math.PI, d2), dT = dist(b, T), len = d1 + d2 + dT;
      if (len > budget || dT < 500 || dist(b, L) < 600) continue;
      if (!clear(a, b, d1, 90) || !clear(b, T, d1 + d2, 60 * Math.min(1, dT / 900))) continue;
      // long, and with real corners in it
      const t1 = Math.abs(Math.sin((j / 16) * 2 * Math.PI - (hd + i * 0.27))), s = len * (0.75 + 0.25 * t1);
      if (s > score) { score = s; best = { a, b, length: len }; }
    }
  }
  return best;
}

const VERT = /* glsl */ `
in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
out vec3 vRel;
out float vY;
void main() {
  vec3 rel = (modelViewMatrix * vec4(position, 1.0)).xyz * mat3(viewMatrix);
  vY = (modelMatrix * vec4(position, 1.0)).y;
  vRel = rel;
  gl_Position = project(rel);
}
`;
const FRAG = /* glsl */ `
in vec3 vRel;
in float vY;
uniform float uBase;
uniform vec4 uTone;
out vec4 fragColor;
void main() {
  float up = max(0.0, vY - uBase), d = length(vRel);
  // a ring every hundred metres of altitude
  float f = abs(fract(vY / 100.0 + 0.5) - 0.5) * 100.0, w = max(1.2, fwidth(vY) * 1.2);
  float ring = 1.0 - smoothstep(w, w * 2.0, f);
  float a = (0.34 * exp(-up / 160.0) + 0.12 * exp(-up / 1100.0) + 0.45 * ring * exp(-up / 1500.0)) * uTone.a;
  a *= smoothstep(20.0, 90.0, d) * smoothstep(2500.0, 1700.0, up);
  fragColor = vec4(uTone.rgb, a);
}
`;
