/**
 * Cumulus clouds. Those near the site grow on top of the thermals of the weather model, so a
 * fresh white cloud with a flat dark base really does mean lift underneath. Each is a cluster
 * of soft, lit puffs; their shadows are drawn into a map that the ground shaders read.
 */
import * as THREE from 'three';
import { clamp01, damp, hash2, lerp, rng, smoothstep } from '../core/math';
import type { Weather } from '../sim/weather';
import { shared, sharedMaterial } from './shared';

const VERT = /* glsl */ `
in vec3 position;
in vec4 iPuff;  // centre relative to the group, size
in vec4 iLook;  // random, opacity, height in cloud 0..1, sun side 0..1
uniform mat4 modelViewMatrix;
out vec2 vUv;
out vec4 vLook;
out vec3 vRight;
out vec3 vUp;
out vec3 vDir;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 rel = (modelViewMatrix * vec4(iPuff.xyz, 1.0)).xyz * mat3(viewMatrix);
  vec3 f = normalize(rel), r = normalize(cross(f, vec3(0.0, 1.0, 0.0))), u = cross(r, f);
  float a = (iLook.x - 0.5) * 1.2, c = cos(a), s = sin(a);
  vec2 q = mat2(c, s, -s, c) * position.xy;
  rel += (r * q.x + u * q.y) * iPuff.w;
  vUv = position.xy;
  vLook = iLook;
  vRight = r * c + u * s;
  vUp = u * c - r * s;
  vDir = f;
  gl_Position = project(rel);
  aerialThrough(rel, 1.0, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec2 vUv;
in vec4 vLook;
in vec3 vRight;
in vec3 vUp;
in vec3 vDir;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  vec2 o = vec2(vLook.x * 7.3, vLook.x * 3.1);
  float n = texture(uDetail, vUv * 0.21 + o).b, n2 = texture(uDetail, vUv * 0.55 + o * 1.7).b;
  float body = 1.0 - r2;
  float a = smoothstep(0.08, 0.62, body * 1.05 + (n - 0.5) * 0.95 + (n2 - 0.5) * 0.4 - 0.12);
  a *= smoothstep(0.0, 0.22, body) * vLook.y;
  if (a < 0.004) discard;
  // shade each puff like a ball, then the whole cloud by height and side
  vec2 e = vUv + (vec2(n, n2) - 0.5) * 0.5;
  vec3 nrm = normalize(vRight * e.x + vUp * e.y - vDir * sqrt(max(0.05, 1.0 - dot(e, e))));
  float d = dot(nrm, uSunDir) * 0.5 + 0.5;
  float lit = mix(0.24, 1.0, smoothstep(0.0, 0.55, vLook.z)) * mix(0.5, 1.0, vLook.w) * mix(0.5, 1.12, d);
  float toSun = max(dot(vDir, uSunDir), 0.0);
  vec3 sun = uSunLight * (lit * 1.18 + 0.9 * pow(toSun, 9.0) * (1.0 - a) + 0.25 * pow(toSun, 3.0));
  vec3 c = sun + uAmbient * (0.9 + 0.7 * vLook.z);
  c = c * vExt + vIns;
  fragColor = vec4(finish(c), a);
}
`;

export interface Cloud {
  /** Thermal index or -1 for scenery far away. */
  thermal: number;
  x: number;
  y: number;
  z: number;
  /** Half width and height at full size. */
  w: number;
  h: number;
  life: number;
  /** Local puffs: x, y, z, size, random, height 0..1. */
  puffs: Float32Array;
}

/** A cloud as seen from above: one main dome and smaller ones leaning on it. Calls `put` with the middle, radius and height share of each, and returns its thickness. */
export function lobes(c: Cloud, put: (x: number, z: number, r: number, top: number) => void) {
  const g = 0.45 + 0.55 * c.life, w = c.w * g, id = Math.round(c.x * 0.37 + c.z * 0.11), n = 9 + (id & 3), turn = hash2(id, 9) * 6.283, long = 1 + 0.5 * hash2(id, 8), cs = Math.cos(turn), sn = Math.sin(turn);
  const at = (u: number, v: number, r: number, t: number) => put(c.x + u * cs * long - v * sn, c.z + u * sn * long + v * cs, r, t);
  at((hash2(id, 5) - 0.5) * w * 0.5, (hash2(id, 6) - 0.5) * w * 0.5, w * 0.58, 1);
  for (let k = 0; k < n; k++) {
    const an = (k / n) * 6.283 + hash2(id, k, 1) * 1.3, r = w * (0.25 + 0.55 * hash2(id, k, 2));
    at(Math.cos(an) * r, Math.sin(an) * r, w * (0.26 + 0.30 * hash2(id, k, 3)), 0.12 + 0.75 * hash2(id, k, 4) ** 1.4);
  }
  return c.h * 2.5 * g;
}

const SHADOW_N = 256, SHADOW_WIDE = 26000;
/** Frays the edges of the shadows. */
let frays: Float32Array | null = null;
function fray() {
  const f = new Float32Array(SHADOW_N * SHADOW_N), px = SHADOW_WIDE / SHADOW_N, soft = (x: number, z: number) => {
    const i = Math.floor(x), j = Math.floor(z), u = smoothstep(0, 1, x - i), v = smoothstep(0, 1, z - j);
    return lerp(lerp(hash2(i, j, 5), hash2(i + 1, j, 5), u), lerp(hash2(i, j + 1, 5), hash2(i + 1, j + 1, 5), u), v);
  };
  for (let j = 0; j < SHADOW_N; j++) for (let i = 0; i < SHADOW_N; i++) f[j * SHADOW_N + i] = 0.5 * soft((i * px) / 620, (j * px) / 620) + 0.3 * soft((i * px) / 270, (j * px) / 270);
  return f;
}

export class Clouds {
  /** Soft discs, the simple way to draw them; hidden while the volumes are on. */
  readonly mesh: THREE.Mesh;
  readonly clouds: Cloud[] = [];
  /** Changes whenever the clouds have grown or shrunk. */
  version = 0;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly mat: THREE.RawShaderMaterial;
  private puffAttr: THREE.InstancedBufferAttribute;
  private lookAttr: THREE.InstancedBufferAttribute;
  private readonly order: { i: number; p: number; d: number }[] = [];
  private timer = 0;
  private shadowTimer = 0;
  private cast = false;
  private casting: Generator<undefined, void> | null = null;
  private readonly shadow = new Uint8Array(SHADOW_N * SHADOW_N);
  private readonly dome = new Float32Array(SHADOW_N * SHADOW_N);
  private readonly shadowTex: THREE.DataTexture;
  private readonly centre: { x: number; z: number };
  /** How deep the camera is inside a cloud, 0..1. */
  inside = 0;

  constructor(private weather: Weather, centre: { x: number; z: number }, base: number, amount: number, seed: number, groundY: (x: number, z: number) => number) {
    this.centre = centre;
    let R = rng(seed + 77);
    const make = (thermal: number, x: number, y: number, z: number, w: number, h: number, n: number, life: number) => {
      const p = new Float32Array(n * 6);
      for (let k = 0; k < n; k++) {
        const a = R() * Math.PI * 2, r = Math.sqrt(R()) * 0.92, core = 1 - r;
        // flat below, domed above, taller in the middle
        const top = 0.16 + 0.84 * core * (0.55 + 0.45 * R()), v = Math.pow(R(), 0.8) * top;
        p.set([Math.cos(a) * r, v, Math.sin(a) * r, lerp(0.30, 0.52, R()) * (0.7 + 0.5 * core), R(), v], k * 6);
      }
      this.clouds.push({ thermal, x, y, z, w, h, life, puffs: p });
    };
    const near = Math.round(26 * amount), far = Math.max(6, Math.round(9 * amount));
    weather.thermals.forEach((t, i) => {
      if (this.clouds.length > 90 * amount) return;
      R = rng(t.seed + 77); // the same thermal always wears the same cloud
      const c = weather.cloudPos(t);
      make(i, c.x, base + (t.top - base) * 0.4, c.z, 190 + 85 * t.strength * (0.8 + 0.5 * R()), 110 + 62 * t.strength * (0.7 + 0.6 * R()), near, t.cloud);
    });
    // Fair-weather clouds all the way to the horizon, tied to places so that they stay put when the grid moves.
    const cell = 8400, inner = weather.thermals.length ? 13500 : 3000, share = (weather.thermals.length ? 0.55 : 0.34) * amount;
    const ci = Math.round(centre.x / cell), cj = Math.round(centre.z / cell);
    for (let j = -7; j <= 7; j++) for (let i = -7; i <= 7; i++) {
      R = rng(((ci + i) * 7919 + (cj + j) * 104729 + seed) >>> 0);
      if (R() > share) continue;
      const x = (ci + i + R() - 0.5) * cell, z = (cj + j + R() - 0.5) * cell, d = Math.hypot(x - centre.x, z - centre.z);
      if (d < inner || d > 56000) continue;
      make(-1, x, base + (R() - 0.4) * 130, z, 320 + R() * 620, 160 + R() * 330, far, 0.55 + 0.45 * R());
    }
    const total = this.clouds.reduce((s, c) => s + c.puffs.length / 6, 0);
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.puffAttr = new THREE.InstancedBufferAttribute(new Float32Array(total * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.lookAttr = new THREE.InstancedBufferAttribute(new Float32Array(total * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iPuff', this.puffAttr);
    this.geo.setAttribute('iLook', this.lookAttr);
    this.geo.instanceCount = 0;
    this.mat = sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.clouds.forEach((c, i) => { for (let p = 0; p < c.puffs.length / 6; p++) this.order.push({ i, p, d: 0 }); });
    this.shadowTex = new THREE.DataTexture(this.shadow, SHADOW_N, SHADOW_N, THREE.RedFormat, THREE.UnsignedByteType);
    this.shadowTex.magFilter = THREE.LinearFilter;
    this.shadowTex.minFilter = THREE.LinearMipmapLinearFilter; // blurred, it mirrors in lakes
    this.shadowTex.generateMipmaps = true;
    this.shadowTex.unpackAlignment = 1;
    shared.uCloudMap.value = this.shadowTex;
    shared.uCloudRect.value.set(centre.x, centre.z, 1 / SHADOW_WIDE, 0);
    shared.uCloudAlt.value.set(0, 0, Math.max(0, groundY(centre.x, centre.z)), base);
  }

  setWeather(w: Weather) {
    this.weather = w;
  }

  update(dt: number, cam: THREE.Vector3) {
    this.timer -= dt;
    this.shadowTimer -= dt;
    if (!this.casting && this.shadowTimer <= 0) { this.casting = this.castShadows(); this.shadowTimer = 0.5; }
    // the first time all at once, or the shadows would come a moment after their clouds
    while (this.casting) { if (this.casting.next().done) { this.casting = null; this.cast = true; } if (this.cast) break; }
    for (const c of this.clouds) {
      if (c.thermal < 0) continue;
      const t = this.weather.thermals[c.thermal];
      if (t) c.life = damp(c.life, t.cloud, 0.4, dt);
    }
    if (this.timer > 0) return;
    this.timer = 0.2;
    this.version++;
    if (!this.mesh.visible) { this.immerse(cam); return; }
    this.mesh.position.set(cam.x, 0, cam.z);
    for (const o of this.order) {
      const c = this.clouds[o.i], q = c.puffs, k = o.p * 6;
      const g = 0.45 + 0.55 * c.life;
      o.d = c.life < 0.02 ? -1 : (c.x + q[k] * c.w * g - cam.x) ** 2 + (c.y + q[k + 1] * c.h * g - cam.y) ** 2 + (c.z + q[k + 2] * c.w * g - cam.z) ** 2;
    }
    this.order.sort((a, b) => b.d - a.d);
    const s = shared.uSunDir.value, sh = Math.hypot(s.x, s.z) || 1, sx = s.x / sh, sz = s.z / sh;
    const P = this.puffAttr.array as Float32Array, L = this.lookAttr.array as Float32Array;
    let n = 0, inside = 0;
    for (const o of this.order) {
      if (o.d < 0) break;
      const c = this.clouds[o.i], q = c.puffs, k = o.p * 6, g = 0.45 + 0.55 * c.life;
      const size = q[k + 3] * c.w * g, d = Math.sqrt(o.d);
      P[n * 4] = c.x + q[k] * c.w * g - cam.x;
      P[n * 4 + 1] = c.y + (q[k + 1] * c.h * 1.5 + size * 0.42) * g;
      P[n * 4 + 2] = c.z + q[k + 2] * c.w * g - cam.z;
      P[n * 4 + 3] = size;
      L[n * 4] = q[k + 4];
      L[n * 4 + 1] = smoothstep(0.02, 0.45, c.life) * smoothstep(size * 0.25, size * 1.1, d) * 0.92;
      L[n * 4 + 2] = clamp01(q[k + 5] * 1.5);
      L[n * 4 + 3] = clamp01(0.5 + 0.6 * (q[k] * sx + q[k + 2] * sz) * Math.min(1, sh * 1.4));
      const dy = c.y + q[k + 1] * c.h - cam.y;
      if (d < size * 0.9 && dy < size) inside = Math.max(inside, (1 - d / (size * 0.9)) * c.life * 1.6);
      n++;
    }
    this.inside = clamp01(inside);
    this.geo.instanceCount = n;
    this.puffAttr.needsUpdate = true;
    this.lookAttr.needsUpdate = true;
  }

  /** How deep the camera is in a cloud, without going through the discs. */
  private immerse(cam: THREE.Vector3) {
    let v = 0;
    for (const c of this.clouds) {
      if (c.life < 0.05) continue;
      const g = 0.45 + 0.55 * c.life, r = Math.hypot(c.x - cam.x, c.z - cam.z) / (c.w * g), h = (cam.y - c.y) / (c.h * 1.5 * g);
      if (r < 1 && h > -0.05 && h < 1) v = Math.max(v, Math.min(1, (1 - r * r) * 2.2) * smoothstep(-0.05, 0.1, h) * (1 - smoothstep(0.75, 1, h + r * r * 0.4)) * c.life * 1.6);
    }
    this.inside = clamp01(v);
  }

  /** How much of the sun the clouds leave at a point in the air. */
  sunThrough(p: { x: number; y: number; z: number }) {
    const s = shared.uSunDir.value;
    if (s.y < 0.03) return 1;
    let hidden = 0;
    for (const c of this.clouds) {
      if (c.life < 0.05 || hidden > 0.99) continue;
      const H = c.h * 2.5 * (0.45 + 0.55 * c.life), mid = (c.y + H * 0.4 - p.y) / s.y;
      if (mid < 0 || Math.sqrt((p.x + s.x * mid - c.x) ** 2 + (p.z + s.z * mid - c.z) ** 2) > c.w * 1.6 + H * 0.5 / s.y) continue;
      lobes(c, (x, z, r, top) => {
        for (const h of [0.1, 0.35, 0.6]) {
          const t = (c.y + H * h - p.y) / s.y, q = 1 - ((p.x + s.x * t - x) ** 2 + (p.z + s.z * t - z) ** 2) / (r * r);
          if (t > 0 && q > 0) hidden = Math.max(hidden, smoothstep(h + 0.05, h + 0.35, Math.sqrt(q * top)));
        }
      });
    }
    return 1 - hidden;
  }

  /**
   * Every point of a cloud goes down along the sun's rays into one level plane; whatever lies below, at any
   * height, finds its shadow there. A little is done with every picture, because all at once would be felt.
   */
  private *castShadows() {
    const s = shared.uSunDir.value.clone(), N = SHADOW_N, E = SHADOW_WIDE, m = this.shadow, dome = this.dome, rough = (frays ??= fray());
    if (s.y < 0.1) { shared.uCloudRect.value.w = 0; return; }
    let n = 0;
    const { x: cx, z: cz } = this.centre, alt = shared.uCloudAlt.value, ref = alt.z;
    dome.fill(0);
    const put = (px: number, pz: number, pr: number, top: number) => {
      const x = ((px - cx) / E + 0.5) * N, z = ((pz - cz) / E + 0.5) * N, r = (pr / E) * N;
      const i0 = Math.max(0, Math.floor(x - r)), i1 = Math.min(N - 1, Math.ceil(x + r)), j0 = Math.max(0, Math.floor(z - r)), j1 = Math.min(N - 1, Math.ceil(z + r));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const v = (1 - ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2) / (r * r)) * top, k = j * N + i;
        if (v > dome[k]) dome[k] = v;
      }
    };
    for (const c of this.clouds) {
      if (c.life < 0.05) continue;
      const H = c.h * 2.5 * (0.45 + 0.55 * c.life), full = smoothstep(0.03, 0.4, c.life);
      for (const h of [0.05, 0.4]) {
        const t = (c.y + H * h - ref) / s.y, dx = s.x * t, dz = s.z * t;
        lobes(c, (x, z, r, top) => { if (top > h * 1.2) put(x - dx, z - dz, r * Math.sqrt(1 - (h * h) / top), top * full); });
      }
      if (++n % 10 === 0) yield;
    }
    for (let k = 0; k < m.length; k++) {
      const i = k % N, j = (k - i) / N, rim = Math.min(i, j, N - 1 - i, N - 1 - j) / 14;
      m[k] = dome[k] > 0 ? 255 * smoothstep(0, 0.3, Math.sqrt(dome[k]) * 1.45 - rough[k]) * Math.min(1, rim) : 0;
      if (k % 16384 === 16383) yield;
    }
    this.shadowTex.needsUpdate = true;
    alt.x = s.x / s.y; alt.y = s.z / s.y;
    shared.uCloudRect.value.set(cx, cz, 1 / E, 0.8 * smoothstep(0.1, 0.3, s.y));
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.shadowTex.dispose();
    this.mesh.removeFromParent();
    shared.uCloudRect.value.w = 0;
  }
}
