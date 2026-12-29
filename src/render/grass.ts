/**
 * Meadow around the camera, drawn only close to the ground: at launch, when landing and on low
 * passes. Tufts sit on a grid that wraps around the camera, so moving only refreshes the edge.
 */
import * as THREE from 'three';
import { clamp, hash2, smoothstep } from '../core/math';
import type { Terrain } from '../world/terrain';
import { sharedMaterial } from './shared';

const VERT = /* glsl */ `
in vec4 position;   // x, y 0..1, z, kind: 0 blade, 1 flower
in vec2 aBlade;     // lean direction
in vec4 aP;         // root relative to the mesh, height in metres
in vec4 aT;         // ground colour, random
uniform mat4 modelViewMatrix;
uniform float uReach;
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
  float d = length(root), size = aP.w * smoothstep(uReach, uReach * 0.62, d);
  bool flower = position.w > 0.5;
  if (flower && r2 > uBreeze.z) size = 0.0;
  float y = position.y;
  vec2 xz = position.xz * (0.55 + 0.45 * aP.w) + aBlade * y * y * size * (0.35 + 0.5 * r3);
  xz = mat2(c, s, -s, c) * xz;
  vec3 w = root + uCam;
  float gust = sin(uTime * 1.9 + dot(w.xz, vec2(0.31, 0.23))) * 0.5 + 0.5, flick = sin(uTime * 7.0 + r1 * 40.0 + w.x * 1.7) * 0.18;
  xz += uBreeze.xy * y * y * size * (0.35 + 0.65 * gust + flick);
  vec3 rel = root + vec3(xz.x * step(0.001, size), y * size, xz.y * step(0.001, size));
  vec3 ground = grade(pow(aT.rgb, vec3(2.2)));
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
  float sun = terrainShade(world.xz) * cloudShade(world.xz) * nearShade(world.xz);
  if (uGliderShade > 0.0) {
    vec4 q = uGliderMat * vec4(vRel, 1.0);
    vec2 e = step(vec2(0.0), q.xy) * step(q.xy, vec2(1.0));
    sun *= 1.0 - uGliderShade * e.x * e.y * textureLod(uGliderMap, q.xy, uGliderLod).r;
  }
  vec3 v = normalize(vRel);
  float through = pow(max(dot(v, uSunDir), 0.0), 3.0) * 0.5; // light shining through the blades
  vec3 c = vC * (uSunLight * (0.25 + 0.75 * max(uSunDir.y, 0.0) + through) * sun + uAmbient);
  fragColor = vec4(finish(c * vExt + vIns), 1.0);
}
`;

function tuft(blades: number): THREE.InstancedBufferGeometry {
  const p: number[] = [], b: number[] = [], idx: number[] = [];
  for (let k = 0; k < blades; k++) {
    const a = (k / blades) * 6.283 + hash2(k, 1) * 0.9, r = 0.02 + 0.2 * Math.sqrt(hash2(k, 2)), h = 0.5 + 0.5 * hash2(k, 3), w = 0.01 + 0.008 * hash2(k, 4);
    const x = Math.cos(a) * r, z = Math.sin(a) * r, sx = -Math.sin(a) * w, sz = Math.cos(a) * w, o = p.length / 4;
    const lx = Math.cos(a + (hash2(k, 5) - 0.5) * 1.6), lz = Math.sin(a + (hash2(k, 5) - 0.5) * 1.6);
    p.push(x - sx, 0, z - sz, 0, x + sx, 0, z + sz, 0, x - sx * 0.75, 0.5 * h, z - sz * 0.75, 0, x + sx * 0.75, 0.5 * h, z + sz * 0.75, 0, x, h, z, 0);
    for (let i = 0; i < 5; i++) b.push(lx, lz);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
  }
  // one flower head per tuft, shown for a few: a shallow five-petalled cup
  const o = p.length / 4, f = 0.017;
  p.push(0, 1.0, 0, 1);
  for (let i = 0; i < 5; i++) p.push(Math.cos(i * 1.2566) * f, 1.045 + 0.02 * (i % 2), Math.sin(i * 1.2566) * f, 1);
  for (let i = 0; i < 6; i++) b.push(0.2, 0.1);
  for (let i = 0; i < 5; i++) idx.push(o, o + 1 + i, o + 1 + ((i + 1) % 5));
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 4));
  g.setAttribute('aBlade', new THREE.BufferAttribute(new Float32Array(b), 2));
  g.setIndex(idx);
  return g;
}

export class Grass {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly aP: Float32Array;
  private readonly aT: Uint8Array;
  private readonly at: Int32Array;
  private readonly n: number;
  private readonly cell: number;
  private stale = 0;
  private readonly rgb: [number, number, number] = [0, 0, 0];

  constructor(private readonly terrain: Terrain, grade: [number, number, number], quality: 'low' | 'medium' | 'high' | 'ultra', private readonly mown: { x: number; z: number }, flowers: number) {
    const [n, cell, blades] = quality === 'low' ? [46, 0.48, 8] : quality === 'medium' ? [70, 0.42, 10] : quality === 'high' ? [90, 0.38, 12] : [120, 0.36, 13];
    this.n = n; this.cell = cell;
    this.geo = tuft(blades);
    this.aP = new Float32Array(n * n * 4);
    this.aT = new Uint8Array(n * n * 4);
    this.at = new Int32Array(n * n * 2).fill(2 ** 30);
    this.geo.setAttribute('aP', new THREE.InstancedBufferAttribute(this.aP, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aT', new THREE.InstancedBufferAttribute(this.aT, 4, true).setUsage(THREE.DynamicDrawUsage));
    this.geo.instanceCount = n * n;
    this.mat = sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, uniforms: { uReach: { value: (n * cell) / 2 }, uGrade: { value: new THREE.Vector3(...grade) }, uBreeze: { value: new THREE.Vector3(0, 0, flowers) } } });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** @param wind horizontal wind near the ground, m/s */
  update(dt: number, cam: THREE.Vector3, wind: { x: number; z: number }) {
    const { terrain: T, n, cell, at, aP, aT, rgb } = this;
    const up = cam.y - T.heightAt(cam.x, cam.z);
    this.mesh.visible = up < 26 && T.resolutionAt(cam.x, cam.z) < 1.6;
    if (!this.mesh.visible) return;
    const m = this.mesh.position;
    if (Math.hypot(m.x - cam.x, m.z - cam.z) > 300) {
      m.set(Math.round(cam.x), Math.round(cam.y), Math.round(cam.z));
      at.fill(2 ** 30);
    }
    // Finer terrain may arrive under grass that is already there.
    this.stale += dt;
    const row = Math.floor(this.stale * 60) % n;
    const ci = Math.floor(cam.x / cell), cj = Math.floor(cam.z / cell), half = n >> 1;
    let changed = false;
    for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
      // the grid cell with these remainders that is closest to the camera
      const i = ci - half + ((((a - ci + half) % n) + n) % n), j = cj - half + ((((b - cj + half) % n) + n) % n), k = b * n + a;
      if (at[k * 2] === i && at[k * 2 + 1] === j && b !== row) continue;
      at[k * 2] = i; at[k * 2 + 1] = j;
      changed = true;
      const h1 = hash2(i, j, 1), h2 = hash2(i, j, 2), h3 = hash2(i, j, 3);
      const x = (i + h1) * cell, z = (j + h2) * cell, o = k * 4;
      let size = 0;
      if (T.colorAt(x, z, rgb)) {
        const [r, g, bl] = rgb, l = 0.3 * r + 0.59 * g + 0.11 * bl;
        // Meadow is greener than it is blue; roads, rock, snow, water and sand are not.
        const green = smoothstep(1.04, 1.2, g / Math.max(1, bl)) * smoothstep(0.9, 0.99, g / Math.max(1, r)) * smoothstep(34, 52, l) * (1 - smoothstep(175, 205, l));
        const short = smoothstep(60, 130, Math.hypot(x - this.mown.x, z - this.mown.z));
        size = green > 0.2 ? clamp(green, 0, 1) * (0.11 + (0.12 + 0.3 * h3 * h3) * short) : 0;
        aT[o] = r; aT[o + 1] = g; aT[o + 2] = bl;
      }
      aT[o + 3] = Math.floor(hash2(i, j, 4) * 255);
      aP[o] = x - m.x; aP[o + 1] = T.heightAt(x, z) - m.y - 0.015; aP[o + 2] = z - m.z; aP[o + 3] = size;
    }
    if (changed) this.geo.attributes.aP.needsUpdate = this.geo.attributes.aT.needsUpdate = true;
    const u = this.mat.uniforms.uBreeze.value as THREE.Vector3, s = Math.hypot(wind.x, wind.z), f = Math.min(0.75, s * 0.12) / Math.max(0.1, s);
    u.x = wind.x * f; u.y = wind.z * f;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
