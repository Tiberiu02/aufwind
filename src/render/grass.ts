/**
 * Meadow around the camera, drawn only close to the ground: at launch, when landing and on low
 * passes. Tufts sit on a grid that wraps around the camera, so moving only refreshes the edge.
 */
import * as THREE from 'three';
import { clamp, damp, hash2, smoothstep } from '../core/math';
import type { Terrain } from '../world/terrain';
import { leafTexture, noLeaf } from '../world/flora/leafpics';
import { CUTOUT, shared, sharedMaterial } from './shared';

/** Under a wing that lies on the grass the grass lies too. */
const LAIN = /* glsl */ `
uniform vec4 uLain;    // middle of its arc (x, z), direction from there to the middle of the wing
uniform vec4 uLainGeo; // radius of the arc, half its angle, chord in the middle, how far it is down
float upright(vec2 w) {
  if (uLainGeo.w <= 0.0) return 1.0;
  vec2 q = w - uLain.xy;
  float r = length(q);
  if (abs(r - uLainGeo.x) > uLainGeo.z) return 1.0;
  float a = abs(atan(q.x * uLain.w - q.y * uLain.z, dot(q, uLain.zw))) / uLainGeo.y;
  float ch = uLainGeo.z * sqrt(max(0.0, 1.0 - pow(min(1.0, 0.955 * a), 2.5))), off = abs(r - uLainGeo.x + 0.12 * ch) - 0.47 * ch;
  return 1.0 - uLainGeo.w * (1.0 - smoothstep(-0.12, 0.10, max(off, (a - 1.0) * uLainGeo.y * r)));
}
`;
const VERT = LAIN + /* glsl */ `
in vec4 position;   // x, y 0..1, z, kind: 0 blade, 1 flower
in vec4 aBlade;     // lean direction, half the width of the blade
in vec4 aP;         // root relative to the mesh, height in metres
in vec4 aT;         // ground colour, random
uniform mat4 modelViewMatrix;
uniform float uReach;
uniform float uGrown;
uniform vec3 uGrade;
uniform vec3 uBreeze; // x, z direction times strength, flowers
out vec3 vC;
out vec3 vRel;
out vec3 vExt;
out vec3 vIns;
vec3 grade(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = max(c.r, max(c.g, c.b)), sat = (hi - min(c.r, min(c.g, c.b))) / max(hi, 1e-3);
  c = max(vec3(0.0), mix(vec3(l), c, mix(uGrade.x, 0.8, smoothstep(0.45, 0.95, sat))));
  return pow(c * uGrade.z, vec3(uGrade.y));
}
void main() {
  float r1 = aT.a, r2 = fract(aT.a * 37.31), r3 = fract(aT.a * 91.7);
  float s = sin(r1 * 6.283), c = cos(r1 * 6.283);
  vec3 root = (modelViewMatrix * vec4(aP.xyz, 1.0)).xyz * mat3(viewMatrix);
  float d = length(root), size = aP.w * uGrown * smoothstep(uReach, uReach * 0.62, d) * upright(root.xz + uCam.xz);
  if (uSnow.y > 0.0) size *= 1.0 - smoothstep(0.25, 0.6, snowOn(root + uCam, vec3(0.0, 1.0, 0.0)));
  bool flower = position.w > 0.5;
  if (flower && r2 > uBreeze.z * (1.0 - max(uFall.x, uFall.y))) size = 0.0;
  float y = position.y;
  // blades are thin; further off each stands for several
  vec2 xz = position.xz * (0.55 + 0.45 * aP.w) + aBlade.zw * mix(0.45, 1.1, smoothstep(1.5, 9.0, d)) + aBlade.xy * y * y * size * (0.35 + 0.5 * r3);
  xz = mat2(c, s, -s, c) * xz;
  vec3 w = root + uCam;
  float gust = sin(uTime * 1.9 + dot(w.xz, vec2(0.31, 0.23))) * 0.5 + 0.5, flick = sin(uTime * 7.0 + r1 * 40.0 + w.x * 1.7) * 0.18;
  xz += uBreeze.xy * y * y * size * (0.35 + 0.65 * gust + flick);
  vec3 rel = root + vec3(xz.x * step(0.001, size), y * size, xz.y * step(0.001, size));
  vec3 ground = grade(pow(aT.rgb, vec3(2.2)));
  if (uFall.x + uFall.y > 0.0) ground = mix(ground, dot(ground, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.36, 0.98, 0.50), 0.30 * uFall.x + 0.62 * uFall.y);
  float shade = mix(0.5, 1.55, y);
  vC = ground * shade * (0.86 + 0.28 * r2);
  if (flower) vC = r3 < 0.42 ? vec3(0.78, 0.76, 0.7) : r3 < 0.78 ? vec3(0.82, 0.58, 0.03) : r3 < 0.9 ? vec3(0.36, 0.16, 0.55) : vec3(0.7, 0.2, 0.38);
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vC;
in vec3 vRel;
in vec3 vExt;
in vec3 vIns;
uniform sampler2D uGliderMap;
uniform mat4 uGliderMat;
uniform float uGliderShade;
uniform float uGliderLod;
out vec4 fragColor;
void main() {
  vec3 world = vRel + uCam;
  float sun = sunAt(world) * sunShadow(vRel, vec3(0.0, 1.0, 0.0));
  if (uGliderShade > 0.0) {
    vec4 q = uGliderMat * vec4(vRel, 1.0);
    vec2 e = step(vec2(0.0), q.xy) * step(q.xy, vec2(1.0));
    sun *= 1.0 - uGliderShade * e.x * e.y * textureLod(uGliderMap, q.xy, uGliderLod).r;
  }
  vec3 v = normalize(vRel);
  float through = pow(max(dot(v, uSunDir), 0.0), 3.0) * 0.5; // light shining through the blades
  float low = smoothstep(-0.05, 0.30, uSunDir.y); // under a low sun the blades stand in each other's shade
  vec3 c = vC * (uSunLight * ((0.25 + through * vec3(0.70, 1.0, 0.35)) * low + 0.75 * max(uSunDir.y, 0.0)) * sun + uAmbient);
  fragColor = vec4(finish(c * vExt + vIns), 1.0);
}
`;

function tuft(blades: number): THREE.InstancedBufferGeometry {
  const p: number[] = [], b: number[] = [], idx: number[] = [];
  for (let k = 0; k < blades; k++) {
    const a = (k / blades) * 6.283 + hash2(k, 1) * 0.9, r = 0.02 + 0.2 * Math.sqrt(hash2(k, 2)), h = 0.5 + 0.5 * hash2(k, 3), w = 0.01 + 0.008 * hash2(k, 4);
    const x = Math.cos(a) * r, z = Math.sin(a) * r, sx = -Math.sin(a) * w, sz = Math.cos(a) * w, o = p.length / 4;
    const lx = Math.cos(a + (hash2(k, 5) - 0.5) * 1.6), lz = Math.sin(a + (hash2(k, 5) - 0.5) * 1.6);
    for (const y of [0, 0, 0.5 * h, 0.5 * h, h]) p.push(x, y, z, 0);
    for (const k of [-1, 1, -0.75, 0.75, 0]) b.push(lx, lz, sx * k, sz * k);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
  }
  // one flower head per tuft, shown for a few: a shallow five-petalled cup
  const o = p.length / 4, f = 0.017;
  p.push(0, 1.0, 0, 1);
  for (let i = 0; i < 5; i++) p.push(Math.cos(i * 1.2566) * f, 1.045 + 0.02 * (i % 2), Math.sin(i * 1.2566) * f, 1);
  for (let i = 0; i < 6; i++) b.push(0.2, 0.1, 0, 0);
  for (let i = 0; i < 5; i++) idx.push(o, o + 1 + i, o + 1 + ((i + 1) % 5));
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 4));
  g.setAttribute('aBlade', new THREE.BufferAttribute(new Float32Array(b), 4));
  g.setIndex(idx);
  return g;
}

// ---------------------------------------------------------------------- tufts further out

const CARD_VERT = LAIN + /* glsl */ `
in vec3 position;   // x, y 0..1, z of two crossed cards
in vec2 uv;
in vec4 aP;
in vec4 aT;
uniform mat4 modelViewMatrix;
uniform vec4 uSpan; // fade in from x to y, out from z to w
uniform float uGrown;
uniform vec3 uGrade;
uniform vec3 uBreeze;
out vec2 vUv;
out vec3 vC;
out vec3 vRel;
out vec3 vExt;
out vec3 vIns;
out float vY;
vec3 grade(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = max(c.r, max(c.g, c.b)), sat = (hi - min(c.r, min(c.g, c.b))) / max(hi, 1e-3);
  c = max(vec3(0.0), mix(vec3(l), c, mix(uGrade.x, 0.8, smoothstep(0.45, 0.95, sat))));
  return pow(c * uGrade.z, vec3(uGrade.y));
}
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 root = (modelViewMatrix * vec4(aP.xyz, 1.0)).xyz * mat3(viewMatrix);
  float d = length(root), size = aP.w * uGrown * smoothstep(uSpan.x, uSpan.y, d) * (1.0 - smoothstep(uSpan.z, uSpan.w, d));
  if (d < 40.0) size *= upright(root.xz + uCam.xz);
  if (uSnow.y > 0.0) size *= 1.0 - smoothstep(0.25, 0.6, snowOn(root + uCam, vec3(0.0, 1.0, 0.0)));
  if (size < 0.02) return;
  float r1 = aT.a, s = sin(r1 * 6.283), c = cos(r1 * 6.283), r2 = fract(r1 * 37.31);
  vec3 p = vec3(position.x * size * 2.3, position.y * size, position.z * size * 2.3);
  p.xz = mat2(c, s, -s, c) * p.xz;
  float gust = sin(uTime * 1.7 + dot(root.xz + uCam.xz, vec2(0.21, 0.17))) * 0.5 + 0.5;
  p.xz += uBreeze.xy * position.y * position.y * size * (0.25 + 0.6 * gust);
  vec3 rel = root + p;
  float q = floor(r2 * 4.0);
  vUv = (vec2(mod(q, 2.0), floor(q * 0.5)) + vec2(uv.x, 1.0 - uv.y)) * 0.5;
  vC = grade(pow(aT.rgb, vec3(2.2))) * (0.90 + 0.2 * fract(r1 * 91.7));
  if (uFall.x + uFall.y > 0.0) vC = mix(vC, dot(vC, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.36, 0.98, 0.50), 0.30 * uFall.x + 0.62 * uFall.y);
  vY = position.y;
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const CARD_FRAG = /* glsl */ `
in vec2 vUv;
in vec3 vC;
in vec3 vRel;
in vec3 vExt;
in vec3 vIns;
in float vY;
uniform sampler2D uLeaf;
out vec4 fragColor;
void main() {
  vec4 t = texture(uLeaf, vUv);
  float a = clamp((t.a - 0.5) / max(fwidth(t.a), 1e-3) + 0.5, 0.0, 1.0);
  if (a < 0.03) discard;
  vec3 world = vRel + uCam, v = normalize(vRel);
  float sun = sunAt(world) * sunShadow(vRel, vec3(0.0, 1.0, 0.0));
  float through = pow(max(dot(v, uSunDir), 0.0), 3.0) * 0.6;
  // the texture brings light and dark, the place brings the colour
  float l = dot(t.rgb, vec3(0.3, 0.6, 0.1)) * 9.0;
  float low = smoothstep(-0.05, 0.30, uSunDir.y);
  vec3 c = vC * mix(0.58, 1.12, clamp(l, 0.0, 1.4) * 0.72) * (uSunLight * ((0.22 + through * vec3(0.70, 1.0, 0.35)) * low + 0.78 * max(uSunDir.y, 0.0)) * sun * mix(0.6, 1.0, vY) + uAmbient * mix(0.55, 1.0, vY));
  fragColor = vec4(finish(c * vExt + vIns), a);
}
`;

function cards(): THREE.InstancedBufferGeometry {
  const p: number[] = [], t: number[] = [], idx: number[] = [];
  for (let k = 0; k < 2; k++) {
    const a = k * 1.5708 + 0.2, c = Math.cos(a) * 0.5, s = Math.sin(a) * 0.5, o = k * 4;
    p.push(-c, 0, -s, c, 0, s, -c, 1, -s, c, 1, s);
    t.push(0, 0, 1, 0, 0, 1, 1, 1);
    idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(t), 2));
  g.setIndex(idx);
  return g;
}

interface RingSpec { n: number; cell: number; ceiling: number; height: (h: number) => number; geometry: THREE.InstancedBufferGeometry; material: THREE.RawShaderMaterial }

/** Plants on a grid that wraps around the camera, so moving only refreshes the edge. */
class Ring {
  readonly mesh: THREE.Mesh;
  private readonly aP: Float32Array;
  private readonly aT: Uint8Array;
  private readonly at: Int32Array;
  private stale = 0;
  private row = -1;
  private full = false;
  /** Nobody is looking yet. */
  hurry = true;
  private readonly rgb: [number, number, number] = [0, 0, 0];

  constructor(private readonly s: RingSpec, private readonly terrain: Terrain, private readonly mown: { x: number; z: number }, private readonly wet: (x: number, z: number) => boolean | undefined, private readonly lawn?: (x: number, z: number) => boolean) {
    const n2 = s.n * s.n, g = s.geometry;
    this.aP = new Float32Array(n2 * 4);
    this.aT = new Uint8Array(n2 * 4);
    this.at = new Int32Array(n2 * 2).fill(2 ** 30);
    g.setAttribute('aP', new THREE.InstancedBufferAttribute(this.aP, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aT', new THREE.InstancedBufferAttribute(this.aT, 4, true).setUsage(THREE.DynamicDrawUsage));
    g.instanceCount = n2;
    this.mesh = new THREE.Mesh(g, s.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** One plant: where it stands in its cell, how tall it is and what colour the ground has there. */
  private plant(a: number, b: number, i: number, j: number) {
    const { terrain: T, at, aP, aT, rgb } = this, { n, cell, height } = this.s, m = this.mesh.position, k = b * n + a;
    at[k * 2] = i; at[k * 2 + 1] = j;
    const h1 = hash2(i, j, 1), h2 = hash2(i, j, 2), h3 = hash2(i, j, 3);
    const x = (i + h1) * cell, z = (j + h2) * cell, o = k * 4;
    let size = 0;
    if (T.colorAt(x, z, rgb)) {
      if (this.lawn?.(x, z)) { rgb[0] = 98; rgb[1] = 112; rgb[2] = 62; }
      const [r, g, bl] = rgb, l = 0.3 * r + 0.59 * g + 0.11 * bl;
      // Meadow is greener than it is blue; roads, rock, snow, water and sand are not.
      const green = smoothstep(1.04, 1.2, g / Math.max(1, bl)) * smoothstep(0.86, 0.97, g / Math.max(1, r)) * smoothstep(34, 52, l) * (1 - smoothstep(175, 205, l));
      const short = smoothstep(60, 130, Math.hypot(x - this.mown.x, z - this.mown.z));
      size = green > 0.2 ? clamp(green, 0, 1) * (0.11 + (0.12 + 0.3 * h3 * h3) * short) : 0;
      if (size && this.wet(x, z)) size = 0; // green lakes are not meadows
      let y = 0, lit = 1;
      if (size) {
        size = height(size);
        y = T.heightAt(x, z);
        // on a slope it stands in the light that falls on the slope
        const s = shared.uSunDir.value, a = (y - T.heightAt(x + 3, z)) / 3, b = (y - T.heightAt(x, z + 3)) / 3;
        lit = clamp((s.y + a * s.x + b * s.z) / (Math.max(0.12, s.y) * Math.sqrt(1 + a * a + b * b)), 0.45, 1.6) ** 0.36;
      }
      aT[o] = Math.min(255, r * lit); aT[o + 1] = Math.min(255, g * lit); aT[o + 2] = Math.min(255, bl * lit);
      aP[o + 1] = y - m.y - 0.02 - cell * 0.02;
    }
    aT[o + 3] = Math.floor(hash2(i, j, 4) * 255);
    aP[o] = x - m.x; aP[o + 2] = z - m.z; aP[o + 3] = size;
  }

  private ci = 0;
  private cj = 0;

  update(dt: number, cam: THREE.Vector3, up: number, res: number) {
    const { at, aP } = this, { n, cell, ceiling } = this.s;
    const near = up < ceiling && res < 2.4, grown = this.s.material.uniforms.uGrown;
    // it comes up out of the ground on the way down, and only once all of it is there
    if (!near || !this.full) grown.value = 0; else grown.value = damp(grown.value, 1 - smoothstep(ceiling * 0.7, ceiling, up), this.hurry ? 60 : 1.6, dt);
    this.mesh.visible = near;
    if (!near) return;
    const m = this.mesh.position;
    let changed = false;
    if (Math.hypot(m.x - cam.x, m.z - cam.z) > 300) {
      // numbers stay small near the camera; what grows here stays where it is
      const x = m.x, y = m.y, z = m.z;
      m.set(Math.round(cam.x), Math.round(cam.y), Math.round(cam.z));
      for (let o = 0; o < aP.length; o += 4) { aP[o] += x - m.x; aP[o + 1] += y - m.y; aP[o + 2] += z - m.z; }
      changed = true;
    }
    const ci = Math.floor(cam.x / cell), cj = Math.floor(cam.z / cell), half = n >> 1, di = ci - this.ci, dj = cj - this.cj;
    const mod = (v: number) => ((v % n) + n) % n;
    // the grid cell with these remainders that is closest to the camera
    const iOf = (a: number) => ci - half + mod(a - ci + half), jOf = (b: number) => cj - half + mod(b - cj + half);
    // Finer terrain may arrive under grass that is already there.
    this.stale += dt;
    const row = Math.floor(this.stale * (this.full ? 20 : 240)) % n;
    if (row !== this.row) { this.row = row; const j = jOf(row); for (let a = 0; a < n; a++) this.plant(a, row, iOf(a), j); changed = true; }
    if (this.full && Math.abs(di) < n && Math.abs(dj) < n) {
      // only the edges that came into reach
      for (let k = 0; k < Math.abs(di); k++) { const i = di > 0 ? ci - half + n - 1 - k : ci - half + k, a = mod(i); for (let b = 0; b < n; b++) this.plant(a, b, i, jOf(b)); changed = true; }
      for (let k = 0; k < Math.abs(dj); k++) { const j = dj > 0 ? cj - half + n - 1 - k : cj - half + k, b = mod(j); for (let a = 0; a < n; a++) this.plant(a, b, iOf(a), j); changed = true; }
    } else {
      let left = 2600;
      for (let b = 0; b < n && left > 0; b++) { const j = jOf(b); for (let a = 0; a < n && left > 0; a++) { const i = iOf(a), k = b * n + a; if (at[k * 2] === i && at[k * 2 + 1] === j) continue; left--; this.plant(a, b, i, j); changed = true; } }
      this.full = left > 0;
    }
    this.ci = ci; this.cj = cj;
    if (changed) this.mesh.geometry.attributes.aP.needsUpdate = this.mesh.geometry.attributes.aT.needsUpdate = true;
  }

  get settled() {
    return this.full || !this.mesh.visible;
  }

  dispose() {
    this.s.geometry.dispose();
    this.s.material.dispose();
  }
}

export class Grass {
  readonly group = new THREE.Group();
  private readonly rings: Ring[] = [];
  private readonly breeze = { value: new THREE.Vector3() };
  private readonly leaf = { value: noLeaf() };
  private gone = false;
  private turn = 0;

  constructor(private readonly terrain: Terrain, grade: [number, number, number], quality: 'low' | 'medium' | 'high' | 'ultra', mown: { x: number; z: number }, flowers: number, wet: (x: number, z: number) => boolean | undefined, lawn?: (x: number, z: number) => boolean) {
    const [n, cell, blades] = quality === 'low' ? [46, 0.48, 8] : quality === 'medium' ? [70, 0.42, 10] : quality === 'high' ? [96, 0.38, 13] : [124, 0.36, 14];
    const uGrade = { value: new THREE.Vector3(...grade) }, reach = (n * cell) / 2;
    this.breeze.value.z = flowers;
    this.rings.push(new Ring({ n, cell, ceiling: 26, height: (h) => h, geometry: tuft(blades), material: sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, uniforms: { uReach: { value: reach }, uGrown: { value: 0 }, uGrade, uBreeze: this.breeze } }) }, terrain, mown, wet, lawn));
    const outer: [number, number, number, number][] = quality === 'low' ? [] : quality === 'medium' ? [[92, 1.0, 40, 0.18]] : quality === 'high' ? [[150, 1.0, 60, 0.18], [130, 3.0, 110, 0.3]] : [[190, 1.0, 75, 0.18], [160, 3.0, 130, 0.32]];
    if (outer.length) void leafTexture('grass').then((t) => { if (this.gone) t.dispose(); else { this.leaf.value.dispose(); this.leaf.value = t; this.leafy = true; } }); else this.leafy = true;
    let from = reach * 0.6;
    for (const [on, oc, ceiling, extra] of outer) {
      const to = (on * oc) / 2, uSpan = { value: new THREE.Vector4(from * 0.8, from * 1.25, to * 0.72, to * 0.98) };
      this.rings.push(new Ring({ n: on, cell: oc, ceiling, height: (h) => h * 0.75 + extra, geometry: cards(), material: sharedMaterial({ vertexShader: CARD_VERT, fragmentShader: CARD_FRAG, side: THREE.DoubleSide, alphaToCoverage: true, ...CUTOUT, uniforms: { uLeaf: this.leaf, uSpan, uGrown: { value: 0 }, uGrade, uBreeze: this.breeze } }) }, terrain, mown, wet, lawn));
      from = to * 0.8;
    }
    for (const r of this.rings) this.group.add(r.mesh);
  }

  private leafy = false;
  /** Rings that are still growing, and the picture of a tuft. */
  get todo() {
    return (this.leafy ? 0 : 1) + this.rings.filter((r) => !r.settled).length;
  }

  /** @param wind horizontal wind near the ground, m/s */
  update(dt: number, cam: THREE.Vector3, wind: { x: number; z: number }, seen: boolean) {
    const up = cam.y - this.terrain.heightAt(cam.x, cam.z), res = this.terrain.resolutionAt(cam.x, cam.z);
    // Once everything has grown the rings take turns: their edges are far enough away.
    this.turn++;
    this.rings.forEach((r, k) => { r.hurry = !seen; if (!r.settled || (this.turn + k) % 3 === 0) r.update(r.settled ? dt * 3 : dt, cam, up, res); });
    const u = this.breeze.value, s = Math.hypot(wind.x, wind.z), f = Math.min(0.75, s * 0.12) / Math.max(0.1, s);
    u.x = wind.x * f; u.y = wind.z * f;
  }

  dispose() {
    for (const r of this.rings) r.dispose();
    this.gone = true;
    this.leaf.value.dispose();
  }
}
