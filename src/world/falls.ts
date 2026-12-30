/**
 * Waterfalls. Nobody lists them: the map knows where the streams are and the elevation data where
 * the cliffs are, and where one runs over the other, water falls.
 */
import * as THREE from 'three';
import { hash2, smoothstep } from '../core/math';
import { sharedMaterial } from '../render/shared';
import type { Terrain } from './terrain';

const VERT = /* glsl */ `
in vec3 position; // middle of the water
in vec3 aDir;     // the way it falls
in vec4 aS;       // side -1..1, metres along, width, 1 fall 0 spray at the foot
in vec2 aF;       // share of the fall behind it, random
uniform mat4 modelViewMatrix;
out vec4 vS;
out vec2 vF;
out vec3 vRel;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 rel = (modelViewMatrix * vec4(position, 1.0)).xyz * mat3(viewMatrix);
  vec3 v = normalize(rel);
  if (aS.w > 0.5) rel += normalize(cross(v, aDir)) * aS.x * aS.z * 0.5;
  else rel += normalize(cross(v, vec3(0.0, 1.0, 0.0))) * aS.x * aS.z * 0.5 + vec3(0.0, aS.y * aS.z * 0.5, 0.0);
  // coarse ground far away must not swallow it
  rel -= v * min(length(rel) * 0.02, 60.0);
  vS = aS; vF = aF; vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec4 vS;
in vec2 vF;
in vec3 vRel;
in vec3 vExt;
in vec3 vIns;
out vec4 c;
void main() {
  float a;
  if (vS.w > 0.5) {
    float x = vS.x * vS.z * 0.5, y = vS.y;
    // streaks that rush down, finer ones in front, and veils that sway
    x += (texture(uDetail, vec2(0.37 + vF.y, y * 0.0021 - uTime * 0.035)).b - 0.5) * vS.z * 0.35 * vF.x;
    float n = texture(uDetail, vec2(x * 0.115 + vF.y, y * 0.0085 - uTime * 0.17)).g * 0.55 + texture(uDetail, vec2(x * 0.31, y * 0.021 - uTime * 0.39)).r * 0.45;
    float edge = 1.0 - smoothstep(0.35, 1.0, abs(vS.x));
    a = smoothstep(0.62 - 0.42 * edge, 0.92 - 0.25 * edge, n) * edge * mix(1.0, 0.72, vF.x) * smoothstep(0.0, 0.02, vF.x + 0.012);
  } else {
    vec2 q = vS.xy;
    float n = texture(uDetail, q * 0.07 + vF.y + vec2(0.0, -uTime * 0.008)).b * 0.6 + texture(uDetail, q * 0.19 - vF.y + uTime * vec2(0.006, -0.02)).b * 0.4;
    a = 0.24 * smoothstep(1.0, 0.0, length(q)) * smoothstep(0.25, 0.75, n + 0.2 * (1.0 - length(q)));
  }
  if (a < 0.01) discard;
  vec3 world = vRel + uCam, v = normalize(vRel);
  float sun = sunAt(world);
  vec3 l = uSunLight * sun * (0.62 + 0.5 * pow(max(dot(v, uSunDir), 0.0), 3.0)) + uAmbient * 1.05;
  c = vec4(finish(0.86 * l * vExt + vIns), a);
}
`;

export interface Streams { at: Uint32Array; pts: Float32Array; big: Uint8Array }

export class Falls {
  readonly group = new THREE.Group();
  private readonly mat = sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  private readonly tiles = new Map<string, THREE.Mesh | null>();
  private queue: { key: string; x: number; y: number; ox: number; oz: number; size: number; s: Streams }[] = [];
  private busy = false;
  private gone = false;
  count = 0;
  /** Feet of the falls, x, y, z and height, for the ears. */
  private readonly feet = new Map<string, number[]>();
  private heard: number[] = [];

  constructor(private readonly terrain: Terrain) {}

  /** @param x,y level 14 tile; streams in local metres */
  add(key: string, x: number, y: number, ox: number, oz: number, size: number, s: Streams) {
    if (this.tiles.has(key) || s.at.length < 2) return;
    this.tiles.set(key, null);
    this.queue.push({ key, x, y, ox, oz, size, s });
    void this.work();
  }

  remove(key: string) {
    const m = this.tiles.get(key);
    if (m) { this.group.remove(m); m.geometry.dispose(); }
    this.tiles.delete(key);
    this.feet.delete(key);
    this.queue = this.queue.filter((q) => q.key !== key);
  }

  private async work() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length && !this.gone) {
      const q = this.queue.shift()!, N = 512;
      const H = await this.terrain.requestGrid(14, q.x * N, q.y * N, N, N);
      if (this.gone || !this.tiles.has(q.key)) continue;
      const cell = q.size / N, at = (px: number, pz: number) => {
        const u = Math.max(0, Math.min(N - 1.001, (px - q.ox) / cell - 0.5)), v = Math.max(0, Math.min(N - 1.001, (pz - q.oz) / cell - 0.5)), i = u | 0, j = v | 0, f = u - i, g = v - j, o = j * N + i;
        return (H[o] * (1 - f) + H[o + 1] * f) * (1 - g) + (H[o + N] * (1 - f) + H[o + N + 1] * f) * g;
      };
      this.heard = [];
      const mesh = this.build(q, at);
      if (this.heard.length) this.feet.set(q.key, this.heard);
      if (mesh) { this.tiles.set(q.key, mesh); this.group.add(mesh); }
      await new Promise((r) => setTimeout(r, 30));
    }
    this.busy = false;
  }

  private build(q: { ox: number; oz: number; s: Streams }, height: (x: number, z: number) => number): THREE.Mesh | null {
    const pos: number[] = [], dir: number[] = [], side: number[] = [], more: number[] = [], idx: number[] = [], STEP = 3;
    for (let l = 0; l + 1 < q.s.at.length; l++) {
      // the stream in even steps, downhill
      const P: number[] = [];
      let carry = 0;
      for (let k = q.s.at[l]; k + 1 < q.s.at[l + 1]; k++) {
        const ax = q.s.pts[k * 2], az = q.s.pts[k * 2 + 1], dx = q.s.pts[k * 2 + 2] - ax, dz = q.s.pts[k * 2 + 3] - az, L = Math.hypot(dx, dz);
        let d = carry;
        for (; d < L; d += STEP) P.push(ax + (dx * d) / L, az + (dz * d) / L);
        carry = d - L;
      }
      const n = P.length / 2;
      if (n < 6) continue;
      let h = Array.from({ length: n }, (_, k) => height(P[k * 2], P[k * 2 + 1]));
      if (h[n - 1] > h[0]) { h.reverse(); const R: number[] = []; for (let k = n - 1; k >= 0; k--) R.push(P[k * 2], P[k * 2 + 1]); P.splice(0, P.length, ...R); }
      h = h.map((v, k) => (h[Math.max(0, k - 1)] + 2 * v + h[Math.min(n - 1, k + 1)]) / 4);
      for (let i = 0; i + 4 < n; i++) {
        if (h[i] - h[i + 3] < 3 * STEP * 1.15) continue;
        let e = i + 3, calm = 0;
        while (e + 1 < n && calm < 3) { calm = h[e] - h[e + 1] < STEP * 0.75 ? calm + 1 : 0; e++; }
        e = Math.max(i + 3, e - calm);
        const drop = h[i] - h[e];
        if (drop > 26 && drop / ((e - i) * STEP) > 1.25) this.fall(P, h, i, e, q.s.big[l] ? 2.2 : 0.45 + 0.55 * smoothstep(25, 110, drop), q, pos, dir, side, more, idx);
        i = e;
      }
    }
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('aDir', new THREE.BufferAttribute(new Float32Array(dir), 3));
    g.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(side), 4));
    g.setAttribute('aF', new THREE.BufferAttribute(new Float32Array(more), 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    g.boundingSphere!.radius += 40;
    const m = new THREE.Mesh(g, this.mat);
    m.position.set(q.ox, 0, q.oz);
    m.renderOrder = 12;
    return m;
  }

  /** One fall: free at first, along the rock once it touches it, and spray where it lands. */
  private fall(P: number[], h: number[], i: number, e: number, big: number, q: { ox: number; oz: number }, pos: number[], dir: number[], side: number[], more: number[], idx: number[]) {
    const pts: [number, number, number][] = [], top = h[i] + 0.4, rnd = hash2(Math.round(P[i * 2]), Math.round(P[i * 2 + 1]), 3);
    for (let k = i; k <= e; k++) { const d = (k - i) * 3; pts.push([P[k * 2] - q.ox, Math.max(h[k] + 1.2, top - 0.6 * d * d), P[k * 2 + 1] - q.oz]); }
    this.count++;
    const drop = pts[0][1] - pts[pts.length - 1][1];
    let along = 0;
    const base = pos.length / 3;
    pts.forEach((p, k) => {
      const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz) || 1;
      if (k) along += Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1], p[2] - pts[k - 1][2]);
      const f = (pts[0][1] - p[1]) / drop, w = big * (1.6 + 0.034 * (pts[0][1] - p[1]));
      for (const s of [-1, 1]) { pos.push(...p); dir.push(dx / L, dy / L, dz / L); side.push(s, along, w, 1); more.push(f, rnd); }
      if (k) { const o = base + k * 2; idx.push(o - 2, o - 1, o, o - 1, o + 1, o); }
    });
    const foot = pts[pts.length - 1];
    this.heard.push(foot[0] + q.ox, foot[1], foot[2] + q.oz, drop * big);
    const R = big * Math.min(34, 5 + drop * 0.11);
    for (let k = 0; k < 4; k++) {
      const o = pos.length / 3, r = R * (0.7 + 0.5 * hash2(k, Math.round(rnd * 999), 5)), x = foot[0] + (hash2(k, 7, 1) - 0.5) * R, z = foot[2] + (hash2(k, 7, 2) - 0.5) * R, y = foot[1] + r * 0.25;
      for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { pos.push(x, y, z); dir.push(0, -1, 0); side.push(u, v, r * 2, 0); more.push(1, rnd + k * 0.31); }
      idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
  }

  /** Foot of the one last heard best. */
  readonly loudest = { x: 0, z: 0 };
  /** How loud the falls are at a point, 0..1. */
  roar(x: number, y: number, z: number) {
    let v = 0;
    for (const f of this.feet.values()) for (let i = 0; i < f.length; i += 4) {
      // sound comes from the whole height of the fall
      const dy = Math.max(0, f[i + 1] - y, y - f[i + 1] - f[i + 3]), d = Math.hypot(f[i] - x, dy, f[i + 2] - z), reach = 60 + f[i + 3] * 1.4;
      if (1 - d / reach > v) { v = 1 - d / reach; this.loudest.x = f[i]; this.loudest.z = f[i + 2]; }
    }
    return v;
  }

  dispose() {
    this.gone = true;
    for (const m of this.tiles.values()) m?.geometry.dispose();
    this.mat.dispose();
    this.group.removeFromParent();
  }
}
