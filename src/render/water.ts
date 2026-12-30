/**
 * Water: waves of all sizes, the sun's glitter on them, and the mountains and clouds that mirror
 * in them. The waves come from one tileable picture that also knows how steep they are on average,
 * so waves too small to be seen still spread the reflections as they do in nature.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from '../core/math';
import type { Terrain } from '../world/terrain';
import { shared } from './shared';

const flat = (v: number[]) => {
  const t = new THREE.DataTexture(new Uint8Array(v), 1, 1);
  t.needsUpdate = true;
  return t;
};

export const water = {
  /** Slope along and across the wind, their squares, height. */
  uWaves: { value: flat([128, 128, 16, 128]) as THREE.Texture },
  /** Wind over the water: direction x, z and m/s; height of the cloud base. */
  uWind: { value: new THREE.Vector4(1, 0, 3, 2500) },
  /** Heights of the country around, and its colour (square root) with the share of sun it gets. */
  uRelief: { value: flat([0, 0, 0, 0]) as THREE.Texture },
  uReliefC: { value: flat([90, 100, 70, 128]) as THREE.Texture },
  uReliefRect: { value: new THREE.Vector4(0, 0, 1, 0) },
};

let asked = false;
export function makeWaves(anisotropy: number) {
  if (asked) return;
  asked = true;
  const w = new Worker(new URL('../workers/material.worker.ts', import.meta.url), { type: 'module' }), N = 256;
  w.onmessage = (e: MessageEvent<Uint8Array<ArrayBuffer>>) => {
    w.terminate();
    const t = new THREE.DataTexture(e.data, N, N);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = Math.min(8, anisotropy);
    t.needsUpdate = true;
    water.uWaves.value = t;
  };
  w.postMessage({ waves: N });
}

const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** What mirrors in the lakes: a small model of the country around, lit like the real one. */
export class Mirror {
  private height: THREE.DataTexture | null = null;
  private color: THREE.DataTexture | null = null;

  constructor(private readonly terrain: Terrain, private readonly grade: readonly [number, number, number]) {}

  private turn = 0;

  /** Takes a few rows per picture, so that flying never stutters. */
  async set(f: { n: number; cell: number; ox: number; oz: number; heights: Float32Array }, shade: Uint8Array) {
    const { n, cell, heights: H } = f, h = new Uint16Array(n * n), c = new Uint8Array(n * n * 4), s = shared.uSunDir.value, [sat, con, bri] = this.grade;
    const rgb: [number, number, number] = [60, 70, 50], turn = ++this.turn;
    for (let j = 0; j < n; j++) {
      if (j % 16 === 15) { await new Promise((res) => setTimeout(res, 12)); if (turn !== this.turn) return; }
      for (let i = 0; i < n; i++) {
        const o = j * n + i, e = o + (i < n - 1 ? 1 : 0), w = o - (i > 0 ? 1 : 0), d = o + (j < n - 1 ? n : 0), u = o - (j > 0 ? n : 0);
        h[o] = THREE.DataUtils.toHalfFloat(H[o]);
        const nx = (H[w] - H[e]) / (2 * cell), nz = (H[u] - H[d]) / (2 * cell), l = Math.hypot(nx, 1, nz);
        this.terrain.colorAt(f.ox + i * cell, f.oz + j * cell, rgb, true);
        const snow = shared.uSnow.value, white = snow.y > 0 ? snow.y * smoothstep(-150, 150, H[o] - snow.x - (300 * nz * snow.z) / l) * smoothstep(1.7, 1.2, l) : 0;
        const r = lin(rgb[0]), g = lin(rgb[1]), b = lin(rgb[2]), y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const k = (v: number) => Math.sqrt(clamp((Math.max(0, y + (v - y) * sat) * bri) ** con, 0, 1) * (1 - white) + 0.7 * white) * 255;
        c[o * 4] = k(r); c[o * 4 + 1] = k(g); c[o * 4 + 2] = k(b);
        c[o * 4 + 3] = clamp(((nx * s.x + s.y + nz * s.z) / l) * (shade[o] / 255), 0, 1) * 255;
      }
    }
    this.drop();
    this.height = new THREE.DataTexture(h, n, n, THREE.RedFormat, THREE.HalfFloatType);
    this.color = new THREE.DataTexture(c, n, n);
    for (const t of [this.height, this.color]) { t.magFilter = t.minFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; }
    const ext = n * cell;
    water.uRelief.value = this.height;
    water.uReliefC.value = this.color;
    water.uReliefRect.value.set(f.ox + ext / 2 - cell / 2, f.oz + ext / 2 - cell / 2, 1 / ext, 1);
  }

  private drop() {
    this.height?.dispose();
    this.color?.dispose();
    this.height = this.color = null;
    water.uReliefRect.value.w = 0;
  }

  dispose() {
    this.turn++;
    this.drop();
  }
}

/** Needs `world`, `gDx`, `gDy` from the ground shader, and MIRROR: steps to look for mountains. */
export const WATER_GLSL = /* glsl */ `
uniform sampler2D uWaves;
uniform vec4 uWind;
uniform sampler2D uRelief;
uniform sampler2D uReliefC;
uniform vec4 uReliefRect;

/** Adds one size of waves: slope x, slope z, and the variance that is too fine to be drawn. */
void waves(vec2 p, float size, float speed, float share, float turn, inout vec3 s, inout float crest) {
  float c = cos(turn), q = sin(turn);
  vec2 a = vec2(uWind.x * c - uWind.y * q, uWind.x * q + uWind.y * c), b = vec2(-a.y, a.x);
  vec2 uv = vec2(dot(p, a) - speed * uTime, dot(p, b)) / size;
  vec4 t = textureGrad(uWaves, uv, vec2(dot(gDx, a), dot(gDx, b)) / size, vec2(dot(gDy, a), dot(gDy, b)) / size);
  vec2 g = (t.rg - 0.50196) * 8.0;
  float amp = sqrt(share);
  s.xy += (a * g.x + b * g.y) * amp;
  s.z += max(t.b * 16.0 - dot(g, g), 0.0) * share;
  crest += (t.a - 0.5) * amp;
}

float reliefAt(vec2 xz) { return textureLod(uRelief, (xz - uReliefRect.xy) * uReliefRect.z + 0.5, 0.0).r; }

/** What lies in direction r above the water: sky, clouds, and the mountains in front of them. */
vec3 mirrored(vec3 p, vec3 r, float spread) {
  float len = max(length(r.xz), 1e-3), el = r.y / len;
  vec2 d = r.xz / len;
  vec3 up = normalize(vec3(r.x, max(r.y, 0.02), r.z)), sky = skyRadiance(up);
  if (uCloudRect.w > 0.0 && el > 0.05 && uSunDir.y > 0.1) {
    float up_ = uWind.w - p.y, gnd = uReliefRect.w > 0.5 ? reliefAt(p.xz + d * up_ / el) : p.y, white = 0.0;
    vec2 to = p.xz - uSunDir.xz / uSunDir.y * (uWind.w - gnd) - uCloudRect.xy;
    // waves draw a cloud out into a long soft glimmer
    for (int i = -1; i <= 1; i++) {
      float e = max(el + float(i) * spread, 0.04);
      vec2 uv = (to + d * up_ / e) * uCloudRect.z + 0.5, in_ = step(abs(uv - 0.5), vec2(0.5));
      white += textureLod(uCloudMap, uv, log2(1.0 + up_ / e * spread * 2.0 * uCloudRect.z * 128.0)).r * in_.x * in_.y * smoothstep(0.05, 0.2, e);
    }
    sky = mix(sky, uSunLight * 0.52 + uAmbient, 0.28 * white);
  }
#if MIRROR > 0
  if (uReliefRect.w > 0.5) {
    float s = 90.0, best = -1.0, at = 0.0, found = 0.0;
    for (int i = 0; i < MIRROR; i++) {
      float a = (reliefAt(p.xz + d * s) - p.y) / s;
      if (a > best) { best = a; if (found < 0.5) at = s; if (a > el) found = 1.0; }
      s *= GROW;
    }
    float cover = smoothstep(-spread, spread, best - el);
    if (cover > 0.0) {
      vec4 t = textureLod(uReliefC, (p.xz + d * at - uReliefRect.xy) * uReliefRect.z + 0.5, 0.0);
      vec3 ext, ins;
      aerial(vec3(d.x, best, d.y) * at, ext, ins);
      sky = mix(sky, t.rgb * t.rgb * (uSunLight * t.a + uAmbient * 0.9) * ext + ins, cover);
    }
  }
#endif
  return sky;
}

/** Light from the water at a point given relative to the camera; body is the colour from its depths. */
vec3 waterLight(vec3 rel, vec3 body, float sunny, float sea) {
  vec3 p = rel + uCam, v = normalize(rel);
  vec2 along = uWind.xy, across = vec2(-along.y, along.x);
  // gusts ruffle the surface in patches, and leave calm streaks along the wind between them
  float gust = texture(uDetail, (p.xz - along * uTime * 1.6) / 1700.0).b * 0.6 + texture(uDetail, vec2(dot(p.xz, along) * 0.22 - uTime * 0.3, dot(p.xz, across)) / 310.0).b * 0.4;
  float U = uWind.z * mix(mix(0.22, 1.55, smoothstep(0.34, 0.66, gust)), mix(0.75, 1.55, smoothstep(0.25, 0.75, gust)), sea);
  float steep = 0.0012 + 0.0046 * U, crest = 0.0;
  vec3 s = vec3(0.0);
  if (sea > 0.0) waves(p.xz, 310.0, 9.0, 0.0022 * sea * (0.5 + 0.1 * uWind.z), 0.5, s, crest);
  waves(p.xz, 47.0, 3.2, steep * 0.24, -0.35, s, crest);
  waves(p.xz, 13.3, 1.75, steep * 0.32, 0.42, s, crest);
  waves(p.xz, 3.7, 0.95, steep * 0.28, -0.12, s, crest);
  float var = s.z + steep * 0.22 + 6e-5, sg = sqrt(var * 0.5);
  // of the unseen waves, those that lean towards the viewer cover more of the view
  float flat_ = max(length(v.xz), 1e-3), down = max(-v.y, 0.0) / flat_;
  vec2 zeta = -s.xy, lean = -v.xz / flat_ * var * 0.5 / sqrt(down * down + 0.64 * var * 0.5);
  vec3 n = normalize(vec3(zeta.x + lean.x, 1.0, zeta.y + lean.y)), r = reflect(v, n);
  r.y = abs(r.y);
  float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(-v, n), 0.0, 1.0), 5.0);
  vec3 up = body * (uSunLight * max(uSunDir.y, 0.0) * 0.85 * sunny + uAmbient) * (1.0 + 2.2 * crest);
  vec3 c = mix(up, mirrored(p, r, 0.02 + 1.7 * sg), fres);
  // the sun, mirrored by every wave that happens to stand right
  if (uSunDir.y > 0.0 && sunny > 0.01) {
    vec3 h = normalize(uSunDir - v);
    vec2 off = h.xz / h.y - zeta;
    float facing = max(max(-v.y, dot(-v, normalize(vec3(zeta.x, 1.0, zeta.y)))), sg), hy = h.y * h.y;
    float g = exp(-dot(off, off) / var) / var * (0.02 + 0.98 * pow(1.0 - clamp(dot(h, -v), 0.0, 1.0), 5.0)) / (4.0 * facing * hy * hy);
    c += uSunLight * min(g, 14.0) * sunny;
  }
  // white horses
  float white = smoothstep(5.5, 13.0, U) * smoothstep(0.11, 0.17, crest + 0.06 * (texture(uDetail, p.xz / 9.0).g - 0.5));
  return mix(c, 0.75 * (uSunLight * max(uSunDir.y, 0.0) * sunny + uAmbient), white * 0.8);
}
`;
