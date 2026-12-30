/** Sailing boats, motor boats with their wakes and, on big Swiss lakes, a passenger ship. */
import * as THREE from 'three';
import { clamp, damp, wrapPi } from '../core/math';
import { solidMaterial } from '../render/objects';
import { sharedMaterial } from '../render/shared';
import { water } from '../render/water';
import type { Terrain } from './terrain';
import { motorboat, sailboat, ship } from './vehicles';

const WAKE_VERT = /* glsl */ `
in vec3 position; // x -1..1, z 0 stern .. 1 end
in mat4 instanceMatrix;
in vec4 aWake; // half width at the stern, spread, length, strength
uniform mat4 modelViewMatrix;
out vec3 vRel;
out vec2 vQ;
out vec2 vM;
out float vOn;
out vec3 vExt;
out vec3 vIns;
void main() {
  float w = aWake.x + aWake.y * position.z;
  vec3 p = vec3(position.x * w, 0.0, position.z * aWake.z);
  vQ = vec2(position.x, position.z);
  vM = vec2(p.x, p.z);
  vOn = aWake.w;
  vec3 rel = (modelViewMatrix * (instanceMatrix * vec4(p, 1.0))).xyz * mat3(viewMatrix);
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const WAKE_FRAG = /* glsl */ `
in vec3 vRel;
in vec2 vQ;
in vec2 vM;
in float vOn;
in vec3 vExt;
in vec3 vIns;
out vec4 c;
void main() {
  float e = abs(vQ.x), n = texture(uDetail, vec2(vM.x * 0.11, vM.y * 0.07 - uTime * 0.12)).g * 0.6 + texture(uDetail, vM * 0.31 - uTime * vec2(0.02, 0.2)).a * 0.4;
  // the two arms, and the churned water behind the propeller
  float arms = smoothstep(0.70, 0.88, e) * (1.0 - smoothstep(0.92, 1.0, e)) * exp(-vQ.y * 2.6), mid = (1.0 - smoothstep(0.08, 0.32, e)) * exp(-vQ.y * 3.4);
  float a = clamp((arms * 0.75 + mid * 1.1) * smoothstep(0.30, 0.62, n + 0.25 * (1.0 - vQ.y)), 0.0, 1.0) * vOn * (1.0 - smoothstep(0.75, 1.0, vQ.y));
  if (a < 0.01) discard;
  vec3 world = vRel + uCam, l = uSunLight * max(uSunDir.y, 0.0) * sunAt(world) + uAmbient;
  c = vec4(finish(0.72 * l * vExt + vIns), a * 0.85);
}
`;

interface Boat { kind: 0 | 1 | 2; x: number; z: number; h: number; want: number; v: number; pace: number; y: number; seed: number; blocked: number }
const PACE = [2.6, 7.5, 5.5], LOOK = [90, 170, 420], SIZE = [8.4, 6.6, 56];

export class Boats {
  readonly group = new THREE.Group();
  private readonly mat = solidMaterial({ instanced: true });
  private readonly wakeMat = sharedMaterial({ vertexShader: WAKE_VERT, fragmentShader: WAKE_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -8 });
  private readonly shapes: THREE.InstancedMesh[];
  private readonly wake: THREE.InstancedMesh;
  private readonly boats: Boat[] = [];
  private readonly base = new THREE.Vector3(1e9, 0, 0);
  private think = 0;
  private first = 24;
  private time = 0;

  /** @param isWater is there open water at this place? undefined while the map is not there yet */
  constructor(private readonly terrain: Terrain, private readonly most: number, private readonly reach: number, private readonly ships: boolean, private readonly isWater: (x: number, z: number) => boolean | undefined) {
    this.shapes = [sailboat(), motorboat(), ship()].map((g, i) => {
      const n = i === 2 ? 2 : most, m = new THREE.InstancedMesh(g, this.mat, n);
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
      m.count = 0; m.frustumCulled = false;
      this.group.add(m);
      return m;
    });
    const w = new THREE.BufferGeometry(), pos: number[] = [], idx: number[] = [];
    for (let j = 0; j <= 10; j++) for (const x of [-1, 0, 1]) pos.push(x, 0, j / 10);
    for (let j = 0; j < 10; j++) for (let i = 0; i < 2; i++) { const a = j * 3 + i; idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3); }
    w.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    w.setAttribute('aWake', new THREE.InstancedBufferAttribute(new Float32Array(most * 4 + 8), 4).setUsage(THREE.DynamicDrawUsage));
    w.setIndex(idx);
    this.wake = new THREE.InstancedMesh(w, this.wakeMat, most + 2);
    this.wake.count = 0; this.wake.frustumCulled = false; this.wake.renderOrder = 5;
    this.group.add(this.wake);
  }

  private open(x: number, z: number, r: number) {
    for (let k = 0; k < 8; k++) if (!this.isWater(x + Math.cos(k * 0.785) * r, z + Math.sin(k * 0.785) * r)) return false;
    return !!this.isWater(x, z);
  }

  private spawn(cam: THREE.Vector3) {
    const near = this.first > 0 ? 60 : 700;
    this.first--;
    for (let k = 0; k < 14 && this.boats.length < this.most; k++) {
      const a = Math.random() * Math.PI * 2, d = near + Math.sqrt(Math.random()) * (this.reach - near), x = cam.x + Math.cos(a) * d, z = cam.z + Math.sin(a) * d;
      const u = Math.random(), kind = this.ships && u < 0.12 && !this.boats.some((b) => b.kind === 2) ? 2 : u < 0.62 ? 0 : 1;
      if (!this.open(x, z, [60, 80, 330][kind]) || this.boats.some((b) => Math.hypot(b.x - x, b.z - z) < 110)) continue;
      const h = Math.random() * Math.PI * 2;
      this.boats.push({ kind: kind as 0 | 1 | 2, x, z, h, want: h, v: PACE[kind], pace: 0.7 + 0.6 * Math.random(), y: this.terrain.heightAt(x, z), seed: Math.random() * 100, blocked: 0 });
    }
  }

  update(dt: number, cam: THREE.Vector3) {
    this.time += dt;
    if ((this.think -= dt) <= 0) {
      this.think = 0.5;
      for (let i = this.boats.length - 1; i >= 0; i--) { const b = this.boats[i]; const d = Math.hypot(b.x - cam.x, b.z - cam.z); if (d > this.reach * 1.3 || (b.blocked > 40 && d > 600)) this.boats.splice(i, 1); }
      if (this.boats.length < this.most) this.spawn(cam);
      for (const b of this.boats) {
        b.y = this.terrain.heightAt(b.x, b.z);
        const L = LOOK[b.kind], ok = (h: number) => [1, 0.6, 0.3].every((k) => this.isWater(b.x + Math.sin(h) * L * k, b.z - Math.cos(h) * L * k));
        if (!ok(b.want)) {
          let found = false;
          for (let k = 1; k <= 6 && !found; k++) for (const s of b.seed > 50 ? [1, -1] : [-1, 1]) if (ok(b.want + s * k * 0.5)) { b.want += s * k * 0.5; found = true; break; }
          b.blocked = found ? 0 : b.blocked + 1;
        } else { b.blocked = 0; if (Math.random() < 0.02) b.want += (Math.random() - 0.5) * 0.8; }
      }
    }
    if (this.base.distanceTo(cam) > 3000) this.base.set(Math.round(cam.x / 100) * 100, 0, Math.round(cam.z / 100) * 100);
    for (const m of [...this.shapes, this.wake]) m.position.copy(this.base);
    const n = [0, 0, 0], M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), W = this.wake.geometry.attributes.aWake as THREE.InstancedBufferAttribute, wind = water.uWind.value;
    let wakes = 0;
    for (const b of this.boats) {
      const turn = wrapPi(b.want - b.h), rate = [0.22, 0.45, 0.045][b.kind];
      // the rudder needs way, and nobody throws it over
      b.h += rate * clamp(b.v / (PACE[b.kind] * 0.6), 0, 1) * clamp(turn / 0.35, -1, 1) * dt;
      const target = PACE[b.kind] * b.pace * (b.kind === 0 ? Math.min(1.5, 0.35 + wind.z * 0.16) : 1) * (b.blocked ? 0.4 : 1);
      b.v = damp(b.v, target, 0.4, dt);
      b.x += Math.sin(b.h) * b.v * dt; b.z -= Math.cos(b.h) * b.v * dt;
      const m = this.shapes[b.kind];
      if (n[b.kind] >= m.instanceMatrix.count) continue;
      const t = this.time + b.seed, rough = Math.min(1, wind.z / 9) * (b.kind === 2 ? 0.1 : 1);
      // the wind leans on the sails
      const cross = wind.x * Math.cos(b.h) + wind.y * Math.sin(b.h), roll = b.kind === 0 ? -cross * Math.min(0.3, wind.z * 0.035) : -clamp(turn, -1.2, 1.2) * (b.kind === 1 ? 0.18 : 0.01);
      E.set((b.kind === 1 ? 0.045 : 0) + 0.02 * rough * Math.sin(t * 1.7), -b.h, roll + 0.03 * rough * Math.sin(t * 1.23));
      Q.setFromEuler(E);
      M.compose(P.set(b.x - this.base.x, b.y + 0.05 * rough * Math.sin(t * 1.9), b.z - this.base.z), Q, S.set(1, 1, 1));
      m.setMatrixAt(n[b.kind]++, M);
      E.set(0, -b.h, 0);
      Q.setFromEuler(E);
      const half = SIZE[b.kind] / 2;
      M.compose(P.set(b.x - this.base.x - Math.sin(b.h) * half * 0.55, b.y + 0.06, b.z - this.base.z + Math.cos(b.h) * half * 0.55), Q, S);
      this.wake.setMatrixAt(wakes, M);
      W.setXYZW(wakes++, [0.8, 0.9, 4.5][b.kind], [3, 15, 42][b.kind], [14, 62, 230][b.kind], Math.min(1, b.v / PACE[b.kind]) * [0.35, 1, 0.8][b.kind]);
    }
    this.shapes.forEach((m, k) => { m.count = n[k]; m.instanceMatrix.needsUpdate = true; });
    this.wake.count = wakes;
    this.wake.instanceMatrix.needsUpdate = true;
    W.needsUpdate = true;
  }

  get count() {
    return this.boats.length;
  }

  dispose() {
    for (const m of [...this.shapes, this.wake]) { m.geometry.dispose(); m.dispose(); }
    this.mat.dispose();
    this.wakeMat.dispose();
    this.group.removeFromParent();
  }
}
