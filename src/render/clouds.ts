/**
 * Cumulus clouds. Those near the site grow on top of the thermals of the weather model, so a
 * fresh white cloud with a flat dark base really does mean lift underneath. Each is a cluster
 * of soft, lit puffs; their shadows are drawn into a map that the ground shaders read.
 */
import * as THREE from 'three';
import { clamp, clamp01, damp, lerp, rng, smoothstep } from '../core/math';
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

const SHADOW_N = 128;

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
  private readonly shadow = new Uint8Array(SHADOW_N * SHADOW_N);
  private readonly shadowTex: THREE.DataTexture;
  private readonly centre: { x: number; z: number };
  private readonly extent = 26000;
  /** How deep the camera is inside a cloud, 0..1. */
  inside = 0;

  constructor(private weather: Weather, centre: { x: number; z: number }, base: number, amount: number, seed: number, private readonly groundY: (x: number, z: number) => number) {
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
      make(i, c.x, t.top, c.z, 190 + 85 * t.strength * (0.8 + 0.5 * R()), 110 + 62 * t.strength * (0.7 + 0.6 * R()), near, t.cloud);
    });
    // Fair-weather clouds all the way to the horizon, tied to places so that they stay put when the grid moves.
    const cell = 8400, inner = weather.thermals.length ? 13500 : 3000, share = (weather.thermals.length ? 0.55 : 0.34) * amount;
    const ci = Math.round(centre.x / cell), cj = Math.round(centre.z / cell);
    for (let j = -7; j <= 7; j++) for (let i = -7; i <= 7; i++) {
      R = rng(((ci + i) * 7919 + (cj + j) * 104729 + seed) >>> 0);
      if (R() > share) continue;
      const x = (ci + i + R() - 0.5) * cell, z = (cj + j + R() - 0.5) * cell, d = Math.hypot(x - centre.x, z - centre.z);
      if (d < inner || d > 56000) continue;
      make(-1, x, base + (R() - 0.4) * 250, z, 320 + R() * 620, 160 + R() * 330, far, 0.55 + 0.45 * R());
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
    shared.uCloudRect.value.set(centre.x, centre.z, 1 / this.extent, 0);
  }

  setWeather(w: Weather) {
    this.weather = w;
  }

  update(dt: number, cam: THREE.Vector3) {
    this.timer -= dt;
    for (const c of this.clouds) {
      if (c.thermal < 0) continue;
      const t = this.weather.thermals[c.thermal];
      if (t) c.life = damp(c.life, t.cloud, 0.4, dt);
    }
    if (this.timer > 0) return;
    this.timer = 0.2;
    this.version++;
    if (!this.mesh.visible) { this.immerse(cam); this.castShadows(); return; }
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
    this.castShadows();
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
    let left = 1;
    for (const c of this.clouds) {
      if (c.life < 0.05) continue;
      const g = 0.45 + 0.55 * c.life, t = (c.y + c.h * 0.6 * g - p.y) / s.y;
      if (t < 0) continue;
      const d = Math.sqrt((p.x + s.x * t - c.x) ** 2 + (p.z + s.z * t - c.z) ** 2) / (c.w * g);
      if (d < 1.1) left = Math.min(left, smoothstep(0.55, 1.1, d));
    }
    return left;
  }

  private castShadows() {
    const s = shared.uSunDir.value, N = SHADOW_N, E = this.extent, m = this.shadow;
    if (s.y < 0.1) { shared.uCloudRect.value.w = 0; return; }
    m.fill(0);
    for (const c of this.clouds) {
      if (c.life < 0.05) continue;
      const h = Math.max(0, c.y - this.groundY(c.x, c.z)) / s.y;
      const x = ((c.x - s.x * h - this.centre.x) / E + 0.5) * N, z = ((c.z - s.z * h - this.centre.z) / E + 0.5) * N;
      const r = (c.w * (0.5 + 0.5 * c.life) * 1.05) / E * N;
      if (x < -r || z < -r || x > N + r || z > N + r) continue;
      const i0 = Math.max(0, Math.floor(x - r - 1)), i1 = Math.min(N - 1, Math.ceil(x + r + 1)), j0 = Math.max(0, Math.floor(z - r - 1)), j1 = Math.min(N - 1, Math.ceil(z + r + 1));
      const dark = c.life * 235;
      for (let j = j0; j <= j1; j++) for (let i = i0, dz = (j + 0.5 - z) ** 2; i <= i1; i++) {
        const v = (1 - smoothstep(0.45, 1.1, Math.sqrt((i + 0.5 - x) ** 2 + dz) / r)) * dark, k = j * N + i;
        if (v > m[k]) m[k] = v;
      }
    }
    this.shadowTex.needsUpdate = true;
    shared.uCloudRect.value.set(this.centre.x, this.centre.z, 1 / E, 0.62 * clamp(s.y * 3, 0, 1));
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.shadowTex.dispose();
    this.mesh.removeFromParent();
    shared.uCloudRect.value.w = 0;
  }
}
