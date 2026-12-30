/** Tree models, one unit tall: trunks, limbs and cards of painted foliage on real branch structure. */
import * as THREE from 'three';
import { clamp, lerp, rng } from '../../core/math';
import type { Species } from './leaves';

export interface TreeModel {
  geometry: THREE.BufferGeometry;
  /** Largest distance from the axis, for a tree one unit tall. */
  radius: number;
}

/** 0 foliage, 1 bark, 2 the shaded inside of the crown. */
type Kind = 0 | 1 | 2;

class Builder {
  p: number[] = [];
  n: number[] = [];
  t: number[] = [];
  s: number[] = [];
  i: number[] = [];
  radius = 0;
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, w: number, shade: number, kind: Kind, flex: number) {
    const m = 1 / (Math.hypot(nx, ny, nz) || 1);
    this.p.push(x, y, z);
    this.n.push(nx * m, ny * m, nz * m);
    this.t.push(u, w);
    this.s.push(shade, kind, flex);
    if (kind === 0) this.radius = Math.max(this.radius, Math.hypot(x, z));
    return this.p.length / 3 - 1;
  }
  quad(a: number, b: number, c: number, d: number) {
    this.i.push(a, b, c, c, b, d);
  }
  /** A tapering tube through points. */
  tube(pts: [number, number, number][], r0: number, r1: number, sides: number, kind: Kind, shade: number) {
    const o = this.p.length / 3;
    pts.forEach(([x, y, z], k) => {
      const r = lerp(r0, r1, k / (pts.length - 1));
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        this.v(x + Math.cos(a) * r, y, z + Math.sin(a) * r, Math.cos(a), 0.1, Math.sin(a), s / sides, y * 6, shade, kind, 0);
      }
    });
    for (let k = 0; k + 1 < pts.length; k++) for (let s = 0; s < sides; s++) {
      const a = o + k * sides + s, b = o + k * sides + ((s + 1) % sides);
      this.i.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  /** Closed, uneven shape of deeper leaves inside the foliage, so that no light falls through the crown. */
  core(cx: number, cy: number, cz: number, rx: number, ry: number, shade: number, R: () => number) {
    const o = this.p.length / 3, S = 6, put = (x: number, y: number, z: number, k: number) => this.v(cx + x * rx * k, cy + y * ry * k, cz + z * rx * k, x + cx * 2, y + 0.3, z + cz * 2, 0.5 + cx + 0.42 * x + 0.23 * z, 0.5 + cy + 0.42 * y + 0.21 * z - 0.15 * x, shade * (0.75 + 0.25 * y), 2, 0);
    put(0, 1, 0, 0.9 + 0.25 * R());
    for (const e of [0.72, -0.05, -0.75]) for (let i = 0; i < S; i++) { const a = ((i + (e < 0 && e > -0.5 ? 0.5 : 0)) / S) * 6.283, h = Math.sqrt(1 - e * e); put(Math.cos(a) * h, e, Math.sin(a) * h, 0.82 + 0.4 * R()); }
    put(0, -1, 0, 0.8 + 0.2 * R());
    for (let i = 0; i < S; i++) {
      const n = (i + 1) % S;
      this.i.push(o, o + 1 + n, o + 1 + i, o + 1 + S * 3, o + 1 + S * 2 + i, o + 1 + S * 2 + n);
      for (let k = 0; k < 2; k++) { const u = o + 1 + k * S, d = u + S; this.i.push(u + i, u + n, d + i, d + i, u + n, d + n); }
    }
  }
  done(): TreeModel {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.t), 2));
    g.setAttribute('look', new THREE.BufferAttribute(new Float32Array(this.s), 3));
    g.setIndex(this.i);
    return { geometry: g, radius: this.radius };
  }
}

interface ConiferSpec { width: number; base: number; levels: number; arms: number; droop: number; lift: number; card: number; core: number; power: number; hang: number; seed: number }

function conifer(o: ConiferSpec): TreeModel {
  const b = new Builder(), R = rng(o.seed);
  b.tube([[0, -0.03, 0], [0, 0.5, 0], [0, 0.985, 0]], 0.0125, 0.001, 5, 1, 0.55);
  const rad = (t: number) => o.width * Math.pow(Math.max(0, 1 - t), o.power) + 0.006;
  // the inside: a slim dark cone
  if (o.core > 0) {
    const s0 = b.p.length / 3, rings = 4, sides = 7;
    for (let k = 0; k < rings; k++) for (let s = 0; s < sides; s++) {
      const t = k / (rings - 1), a = (s / sides) * 6.283 + k * 0.4, r = rad(t * 0.92) * o.core;
      b.v(Math.cos(a) * r, o.base + 0.02 + (0.93 - o.base) * t, Math.sin(a) * r, Math.cos(a), 0.4, Math.sin(a), 0.1 + 1.6 * t, 0.06 + (s % 4) * 0.12, 0.45 + 0.3 * t, 2, 0);
    }
    for (let k = 0; k + 1 < rings; k++) for (let s = 0; s < sides; s++) {
      const a = s0 + k * sides + s, c = s0 + k * sides + ((s + 1) % sides);
      b.i.push(a, a + sides, c, c, a + sides, c + sides);
    }
  }
  for (let l = 0; l < o.levels; l++) {
    const t = clamp((l + 0.35 * R()) / o.levels, 0, 0.985), y = o.base + (0.985 - o.base) * Math.pow(t, 0.94);
    const arms = t > 0.88 ? Math.max(4, o.arms - 2) : o.arms, up = lerp(-o.droop, o.lift, Math.pow(t, 1.25));
    for (let i = 0; i < arms; i++) {
      const a = (i / arms) * 6.283 + l * 2.4 + (R() - 0.5) * 0.5, c = Math.cos(a), s = Math.sin(a);
      const inner = i % 2 === 1; // shorter, steeper sprays close the crown between the long branches
      const len = rad(t) * (0.78 + 0.42 * R()) * (inner ? 0.78 : 1), wid = len * o.card * (0.9 + 0.25 * R()) * (inner ? 1.25 : 1), e = up + (R() - 0.5) * 0.18 - (inner ? 0.55 + 0.25 * t : 0), row = R() < 0.5 ? 0 : 0.5;
      const ids: number[] = [], yb = y + (R() - 0.5) * 0.012;
      for (let k = 0; k < 3; k++) {
        const q = k / 2, out = len * q * Math.cos(e), h = yb + len * (q * Math.sin(e) - o.droop * 0.42 * q * q * (1 - t) + 0.16 * q * q * q);
        for (let j = -1; j <= 1; j++) {
          // the side twigs hang down like a curtain, so the spray is a steep little roof
          const side = j * wid * (0.5 - 0.17 * o.hang), dip = Math.abs(j) * wid * (0.1 + 0.42 * o.hang) * (0.65 + 0.35 * (1 - t));
          const x = c * out - s * side, z = s * out + c * side;
          ids.push(b.v(x, h - dip, z, c * 0.75 - s * j * 0.55, 0.62, s * 0.75 + c * j * 0.55, 0.005 + q * 0.99, row + 0.25 + j * 0.245, (0.30 + 0.70 * Math.pow(q, 0.75)) * (0.6 + 0.4 * t) * (j ? 0.86 : 1) * (inner ? 0.8 : 1), 0, q));
        }
      }
      for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) b.quad(ids[k * 3 + j], ids[k * 3 + 3 + j], ids[k * 3 + j + 1], ids[k * 3 + 4 + j]);
    }
  }
  return b.done();
}

interface CrownSpec { width: number; base: number; lumps: number; cards: number; card: number; trunk: number; flat: number; seed: number; core: number; bare?: boolean }

/** Crowns made of leafy lumps on spreading limbs. */
function crown(o: CrownSpec): TreeModel {
  const b = new Builder(), R = rng(o.seed), cy = (1 + o.base) / 2, ry = (1 - o.base) / 2;
  const lumps: { x: number; y: number; z: number; r: number }[] = [];
  for (let l = 0; l < o.lumps; l++) {
    // spread over an ellipsoid, a few inside
    const v = 1 - (2 * (l + 0.5)) / o.lumps, a = l * 2.39996 + (R() - 0.5) * 0.9, h = Math.sqrt(1 - v * v), k = l % 5 === 4 ? 0.35 : 0.52 + 0.30 * R();
    // no tree is a ball: it leans to the light and has limbs of its own
    const lobe = 1 + 0.15 * Math.sin(a + o.seed) + 0.12 * Math.sin(2 * a + o.seed * 1.7), top = v > 0 ? 1 : o.flat, r = o.width * lerp(0.31, 0.5, R()) * (v < -0.6 ? 0.8 : v > 0.75 ? 0.86 : 1);
    lumps.push({ x: Math.cos(a) * h * k * o.width * lobe, y: cy + v * Math.min(0.76, k + 0.08) * ry * top, z: Math.sin(a) * h * k * o.width * lobe, r });
  }
  if (o.trunk > 0) {
    b.tube([[0, -0.03, 0], [0.006, o.base * 0.6, 0.004], [0, o.base + ry * 0.8, 0]], o.trunk, o.trunk * 0.5, 6, 1, o.bare ? 0.95 : 0.6);
    for (const l of lumps) if (R() < 0.6) b.tube([[0, o.base * (0.8 + 0.4 * R()), 0], [l.x * 0.55, lerp(o.base, l.y, 0.6), l.z * 0.55], [l.x, l.y, l.z]], o.trunk * 0.42, o.trunk * 0.12, 3, 1, 0.5);
  }
  const yr = Math.min(1, ry / (o.width * 0.9));
  for (const l of lumps) {
    if (o.core > 0) b.core(l.x, l.y, l.z, l.r * o.core, l.r * o.core * yr, 0.45 + 0.45 * clamp((l.y - o.base) / (1 - o.base), 0, 1), R);
    const ox = l.x / o.width, oy = (l.y - cy) / ry, oz = l.z / o.width;
    for (let k = 0; k < o.cards; k++) {
      let dx = 0, dy = 0, dz = 0;
      // leaves face outwards; the side turned to the trunk stays empty
      for (let tries = 0; tries < 6; tries++) {
        const v = R() * 2 - 1, a = R() * 6.283, h = Math.sqrt(1 - v * v);
        dx = Math.cos(a) * h; dy = v; dz = Math.sin(a) * h;
        if (dx * ox + dy * oy + dz * oz > -0.25) break;
      }
      const f = 0.72 + 0.34 * R(), x = l.x + dx * l.r * f, y = Math.min(0.99, l.y + dy * l.r * f * yr), z = l.z + dz * l.r * f;
      // card basis around a tilted copy of the outward direction
      const n = new THREE.Vector3(dx + (R() - 0.5) * 0.9, dy + 0.25 + (R() - 0.5) * 0.9, dz + (R() - 0.5) * 0.9).normalize();
      const u = new THREE.Vector3(n.z, 0, -n.x);
      if (u.lengthSq() < 1e-4) u.set(1, 0, 0);
      u.normalize();
      const w = new THREE.Vector3().crossVectors(n, u), rot = R() * 6.283, cr = Math.cos(rot), sr = Math.sin(rot), size = o.card * (0.78 + 0.5 * R());
      const q = (R() * 4) | 0, u0 = (q & 1) * 0.5, v0 = (q >> 1) * 0.5;
      const nx = dx * 0.55 + (x / o.width) * 0.8, ny = dy * 0.6 + ((y - cy) / ry) * 0.6 + 0.18, nz = dz * 0.55 + (z / o.width) * 0.8;
      const deep = clamp(Math.hypot(x / o.width, (y - cy) / ry, z / o.width), 0, 1), shade = (0.42 + 0.58 * deep * deep) * lerp(0.62, 1, clamp((y - o.base) / (1 - o.base), 0, 1));
      const ids = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([i, j]) => {
        const p = i * cr - j * sr, s = i * sr + j * cr;
        return b.v(x + (u.x * p + w.x * s) * size, y + (u.y * p + w.y * s) * size, z + (u.z * p + w.z * s) * size, nx, ny, nz, u0 + (i * 0.49 + 0.5) * 0.5, v0 + (j * 0.49 + 0.5) * 0.5, shade, 0, 0.6 + 0.4 * deep);
      });
      b.quad(ids[0], ids[1], ids[2], ids[3]);
    }
  }
  return b.done();
}

function palm(): TreeModel {
  const b = new Builder(), R = rng(71), bend = (y: number) => 0.035 * y * y;
  const trunk: [number, number, number][] = [];
  for (let k = 0; k <= 6; k++) trunk.push([bend(k / 6), (k / 6) * 0.86 - 0.02, 0]);
  b.tube(trunk, 0.022, 0.013, 7, 1, 0.9);
  const N = 24;
  for (let f = 0; f < N; f++) {
    const a = f * 2.39996, c = Math.cos(a), s = Math.sin(a), up = lerp(-0.6, 1.25, f / N), len = 0.29 * (0.85 + 0.3 * R()), wid = 0.074, row = f & 1 ? 0.5 : 0, ids: number[] = [];
    for (let k = 0; k < 5; k++) {
      const q = k / 4, out = len * (Math.cos(up) * q + 0.12 * q * q), h = 0.845 + len * (Math.sin(up) * q - 0.95 * q * q);
      for (let j = -1; j <= 1; j++) {
        const side = j * wid, dip = Math.abs(j) * wid * (0.35 + 0.55 * q);
        ids.push(b.v(bend(0.86) + c * out - s * side, h - dip, s * out + c * side, c * 0.3 - s * j * 0.5, 0.85, s * 0.3 + c * j * 0.5, q, row + 0.25 + j * 0.245, 0.55 + 0.45 * q, 0, q));
      }
    }
    for (let k = 0; k < 4; k++) for (let j = 0; j < 2; j++) b.quad(ids[k * 3 + j], ids[k * 3 + 3 + j], ids[k * 3 + j + 1], ids[k * 3 + 4 + j]);
  }
  return b.done();
}

/** `detail` 0.5..1 scales the number of cards for slower devices. */
export function treeModel(sp: Species, detail = 1): TreeModel {
  // fewer branches are a little larger, so that no light falls through the crown
  const n = (x: number) => Math.max(3, Math.round(x * detail)), k = detail ** -0.5, c = detail ** -0.25;
  switch (sp) {
    case 'spruce': return conifer({ width: 0.165, base: 0.04, levels: n(27), arms: 10, droop: 0.4, lift: 0.7, card: 0.82 * k, core: 0.3, power: 0.92, hang: 1, seed: 5 });
    case 'larch': return conifer({ width: 0.17, base: 0.1, levels: n(21), arms: 8, droop: 0.28, lift: 0.75, card: 0.78 * k, core: 0.16, power: 0.82, hang: 0.7, seed: 8 });
    case 'pine': return crown({ width: 0.24, base: 0.42, lumps: n(13), cards: n(15), card: 0.075 * c, trunk: 0.018, flat: 0.75, seed: 21, core: 0.5, bare: true });
    case 'beech': return crown({ width: 0.34, base: 0.1, lumps: n(20), cards: n(23), card: 0.072 * c, trunk: 0.022, flat: 0.95, seed: 3, core: 0.6 });
    case 'maple': return crown({ width: 0.3, base: 0.14, lumps: n(17), cards: n(23), card: 0.075 * c, trunk: 0.021, flat: 0.9, seed: 14, core: 0.6 });
    case 'tropic': return crown({ width: 0.42, base: 0.26, lumps: n(17), cards: n(22), card: 0.082 * c, trunk: 0.024, flat: 0.55, seed: 33, core: 0.58 });
    case 'shrub': return crown({ width: 0.72, base: 0, lumps: n(8), cards: n(16), card: 0.2 * c, trunk: 0, flat: 0.5, seed: 44, core: 0.6 });
    default: return palm();
  }
}
