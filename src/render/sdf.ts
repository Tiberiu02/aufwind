/**
 * Small modelling kit: shapes are written as signed distance functions and turned into smooth
 * meshes with surface nets. People, harnesses, cows and huts are modelled in code this way, so
 * the game ships without any 3D model files.
 */
import * as THREE from 'three';

/** Several times faster than Math.hypot, which guards against overflows that cannot happen here. */
const len = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);

export type V3 = [number, number, number];
export type Sdf = (x: number, y: number, z: number) => number;
/** Colour with gloss in the fourth channel, all 0..1. */
export type Paint = (x: number, y: number, z: number, n: V3) => [number, number, number, number];

export const ball = (c: V3, r: number): Sdf => (x, y, z) => len(x - c[0], y - c[1], z - c[2]) - r;

export const ellipsoid = (c: V3, r: V3): Sdf => (x, y, z) => {
  const px = (x - c[0]) / r[0], py = (y - c[1]) / r[1], pz = (z - c[2]) / r[2];
  const k0 = len(px, py, pz), k1 = len(px / r[0], py / r[1], pz / r[2]);
  return k1 < 1e-9 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
};

/** Capsule whose radius goes from ra to rb. */
export const limb = (a: V3, b: V3, ra: number, rb: number): Sdf => {
  const ba = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = ba[0] ** 2 + ba[1] ** 2 + ba[2] ** 2;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const h = Math.min(1, Math.max(0, (px * ba[0] + py * ba[1] + pz * ba[2]) / l2));
    return len(px - ba[0] * h, py - ba[1] * h, pz - ba[2] * h) - (ra + (rb - ra) * h);
  };
};

export const box = (c: V3, h: V3, r = 0): Sdf => (x, y, z) => {
  const qx = Math.abs(x - c[0]) - h[0] + r, qy = Math.abs(y - c[1]) - h[1] + r, qz = Math.abs(z - c[2]) - h[2] + r;
  return len(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
};

export const union = (k: number, ...f: Sdf[]): Sdf => (x, y, z) => {
  let d = f[0](x, y, z);
  for (let i = 1; i < f.length; i++) {
    const e = f[i](x, y, z);
    if (k <= 0) { d = Math.min(d, e); continue; }
    const h = Math.max(k - Math.abs(d - e), 0) / k;
    d = Math.min(d, e) - h * h * k * 0.25;
  }
  return d;
};
export const cut = (a: Sdf, b: Sdf, k = 0.01): Sdf => (x, y, z) => {
  const d = a(x, y, z), e = -b(x, y, z), h = Math.max(k - Math.abs(d - e), 0) / k;
  return Math.max(d, e) + h * h * k * 0.25;
};
export const shell = (a: Sdf, t: number): Sdf => (x, y, z) => Math.abs(a(x, y, z)) - t;

let grain = 1;
/** Everything modelled in `make` gets cells that are k times larger: for a look from further away, and k^3 times faster to make. */
export function coarsely<T>(k: number, make: () => T): T {
  grain = k;
  try { return make(); } finally { grain = 1; }
}

/** Segments of a round thing at this grain. */
export const facets = (n: number) => Math.max(4, Math.round(n / grain));

/** Turn a distance function into an indexed mesh with smooth normals and vertex colours. */
export function mesh(f: Sdf, min: V3, max: V3, res: number, paint: Paint): THREE.BufferGeometry {
  if (grain > 1) { res *= grain; min = min.map((v) => v - res) as V3; max = max.map((v) => v + res) as V3; }
  const nx = Math.ceil((max[0] - min[0]) / res) + 1, ny = Math.ceil((max[1] - min[1]) / res) + 1, nz = Math.ceil((max[2] - min[2]) / res) + 1;
  const v = new Float32Array(nx * ny * nz);
  const at = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  // Blocks of four cells a side: where the middle is far from the surface the rest need not be asked.
  const B = 4, far = 1.8 * Math.sqrt(3) * res * (B - 1) / 2;
  for (let K = 0; K < nz; K += B) for (let J = 0; J < ny; J += B) for (let I = 0; I < nx; I += B) {
    const mid = f(min[0] + (I + (B - 1) / 2) * res, min[1] + (J + (B - 1) / 2) * res, min[2] + (K + (B - 1) / 2) * res), skip = Math.abs(mid) > far;
    for (let k = K; k < Math.min(nz, K + B); k++) for (let j = J; j < Math.min(ny, J + B); j++) for (let i = I; i < Math.min(nx, I + B); i++) v[at(i, j, k)] = skip ? mid : f(min[0] + i * res, min[1] + j * res, min[2] + k * res);
  }
  const id = new Int32Array(nx * ny * nz).fill(-1);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  const E = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const o = at(i, j, k), oy = o + nx, oz = o + nx * ny, oyz = oz + nx;
    const neg = +(v[o] < 0) + +(v[o + 1] < 0) + +(v[oy] < 0) + +(v[oy + 1] < 0) + +(v[oz] < 0) + +(v[oz + 1] < 0) + +(v[oyz] < 0) + +(v[oyz + 1] < 0);
    if (neg === 0 || neg === 8) continue;
    const c = [v[o], v[o + 1], v[oy], v[oy + 1], v[oz], v[oz + 1], v[oyz], v[oyz + 1]];
    let x = 0, y = 0, z = 0, n = 0;
    for (const [a, b] of E) {
      if (c[a] < 0 === c[b] < 0) continue;
      const t = c[a] / (c[a] - c[b]);
      x += (a & 1) + ((b & 1) - (a & 1)) * t;
      y += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
      z += (a >> 2) + ((b >> 2) - (a >> 2)) * t;
      n++;
    }
    const px = min[0] + (i + x / n) * res, py = min[1] + (j + y / n) * res, pz = min[2] + (k + z / n) * res;
    const e = res * 0.35;
    const gx = f(px + e, py, pz) - f(px - e, py, pz), gy = f(px, py + e, pz) - f(px, py - e, pz), gz = f(px, py, pz + e) - f(px, py, pz - e);
    const l = 1 / (len(gx, gy, gz) || 1);
    const nn: V3 = [gx * l, gy * l, gz * l];
    id[at(i, j, k)] = pos.length / 3;
    pos.push(px, py, pz);
    nor.push(...nn);
    col.push(...paint(px, py, pz, nn));
  }
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = v[at(i, j, k)] < 0;
    if (s !== v[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)], !s);
    if (s !== v[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], id[at(i, j, k - 1)], !s);
    if (s !== v[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)], !s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(col.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255))), 4, true));
  g.setIndex(idx);
  return g;
}

/** Merge geometries that share the attribute layout position/normal/color. */
export function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let nv = 0, ni = 0;
  for (const g of list) { nv += g.attributes.position.count; ni += g.index!.count; }
  const p = new Float32Array(nv * 3), n = new Float32Array(nv * 3), c = new Uint8Array(nv * 4), ix = new Uint32Array(ni);
  let a = 0, b = 0;
  for (const g of list) {
    p.set(g.attributes.position.array as Float32Array, a * 3);
    n.set(g.attributes.normal.array as Float32Array, a * 3);
    c.set(g.attributes.color.array as Uint8Array, a * 4);
    const src = g.index!.array;
    for (let i = 0; i < src.length; i++) ix[b + i] = src[i] + a;
    a += g.attributes.position.count; b += src.length;
  }
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', new THREE.BufferAttribute(p, 3));
  o.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  o.setAttribute('color', new THREE.BufferAttribute(c, 4, true));
  o.setIndex(new THREE.BufferAttribute(ix, 1));
  return o;
}

/** Plain geometry (three.js primitives) given a flat colour so it can be merged with the rest. */
export function tint(g: THREE.BufferGeometry, r: number, gg: number, b: number, gloss = 0): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) c.set([r * 255, gg * 255, b * 255, gloss * 255], i * 4);
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', g.attributes.position);
  o.setAttribute('normal', g.attributes.normal);
  o.setAttribute('color', new THREE.BufferAttribute(c, 4, true));
  if (g.index) o.setIndex(g.index);
  else o.setIndex(Array.from({ length: n }, (_, i) => i));
  return o;
}

export const hex = (h: string): V3 => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
/** sRGB hex to linear. */
export const lin = (h: string): V3 => hex(h).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as V3;
