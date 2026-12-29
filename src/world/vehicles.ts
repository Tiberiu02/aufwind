/** Cars, vans, buses, railway cars and boats, made in code. All of them look towards -z and stand on y = 0. */
import * as THREE from 'three';
import { merge, tint, type V3 } from '../render/sdf';

const PAINT: [number, number, number, number] = [1, 1, 1, 0.55], GLASS: [number, number, number, number] = [0.018, 0.022, 0.028, 0.95], TRIM: [number, number, number, number] = [0.03, 0.03, 0.033, 0.15];

class Hull {
  readonly p: number[] = [];
  readonly n: number[] = [];
  readonly c: number[] = [];
  readonly i: number[] = [];
  /** Corners clockwise as seen from outside. */
  quad(a: V3, d: V3, c: V3, b: V3, col: number[]) {
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2], vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1, o = this.p.length / 3;
    nx /= l; ny /= l; nz /= l;
    for (const q of [a, b, c, d]) { this.p.push(...q); this.n.push(nx, ny, nz); this.c.push(...col.map((v) => Math.round(v * 255))); }
    this.i.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  geometry() {
    // soften: normals of points that nearly coincide are averaged where the faces are nearly level
    const m = this.p.length / 3, nn = this.n.slice(), key = new Map<string, number[]>();
    for (let k = 0; k < m; k++) { const s = `${Math.round(this.p[k * 3] * 200)},${Math.round(this.p[k * 3 + 1] * 200)},${Math.round(this.p[k * 3 + 2] * 200)}`; (key.get(s) ?? key.set(s, []).get(s)!).push(k); }
    for (const g of key.values()) for (const a of g) {
      let x = 0, y = 0, z = 0;
      for (const b of g) if (this.n[a * 3] * this.n[b * 3] + this.n[a * 3 + 1] * this.n[b * 3 + 1] + this.n[a * 3 + 2] * this.n[b * 3 + 2] > 0.74) { x += this.n[b * 3]; y += this.n[b * 3 + 1]; z += this.n[b * 3 + 2]; }
      const l = Math.hypot(x, y, z) || 1;
      nn[a * 3] = x / l; nn[a * 3 + 1] = y / l; nn[a * 3 + 2] = z / l;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nn), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(this.c), 4, true));
    g.setIndex(this.i);
    return g;
  }
}

/** One station along the body: z, sill, belt line, roof, half width at the belt and at the roof, what the side above the belt is made of, and the top. */
type Station = [number, number, number, number, number, number, 'g' | 'p', 'g' | 'p'];

function loft(st: Station[], sill: number): THREE.BufferGeometry {
  const h = new Hull();
  const ring = (s: Station): V3[] => [[-s[4] * 0.95, s[1], s[0]], [-s[4], sill, s[0]], [-s[4] * 0.985, s[2], s[0]], [-s[5], s[3], s[0]], [s[5], s[3], s[0]], [s[4] * 0.985, s[2], s[0]], [s[4], sill, s[0]], [s[4] * 0.95, s[1], s[0]]];
  for (let k = 0; k + 1 < st.length; k++) {
    const a = ring(st[k]), b = ring(st[k + 1]), side = st[k][6] === 'g' ? GLASS : PAINT, top = st[k][7] === 'g' ? GLASS : PAINT;
    const cols = [TRIM, PAINT, side, top, side, PAINT, TRIM];
    for (let e = 0; e < 7; e++) h.quad(a[e], a[e + 1], b[e + 1], b[e], cols[e]);
  }
  for (const [s, front] of [[st[0], true], [st[st.length - 1], false]] as const) {
    const r = ring(s);
    const q = (i: number, j: number, k: number, l: number, c: number[]) => (front ? h.quad(r[i], r[j], r[k], r[l], c) : h.quad(r[l], r[k], r[j], r[i], c));
    q(0, 7, 6, 1, TRIM); q(1, 6, 5, 2, PAINT);
    if (s[3] - s[2] > 0.01) q(2, 5, 4, 3, s[6] === 'g' ? GLASS : PAINT);
  }
  return h.geometry();
}

function wheels(z: number[], x: number, r: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const q of z) for (const s of [-1, 1]) {
    const t = new THREE.CylinderGeometry(r, r, 0.2, 12); t.rotateZ(Math.PI / 2).translate(s * (x - 0.07), r, q);
    const hub = new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.21, 10); hub.rotateZ(Math.PI / 2).translate(s * (x - 0.068), r, q);
    out.push(tint(t, 0.012, 0.012, 0.013, 0.05), tint(hub, 0.28, 0.29, 0.31, 0.6));
  }
  return out;
}
const slab = (w: number, h: number, l: number, x: number, y: number, z: number, c: V3, gloss: number) => { const b = new THREE.BoxGeometry(w, h, l); b.translate(x, y, z); return tint(b, c[0], c[1], c[2], gloss); };

export function car(): THREE.BufferGeometry {
  const body = loft([
    [-2.12, 0.30, 0.60, 0.62, 0.70, 0.62, 'p', 'p'], [-2.02, 0.22, 0.70, 0.73, 0.84, 0.74, 'p', 'p'], [-1.55, 0.20, 0.82, 0.86, 0.88, 0.78, 'p', 'p'], [-0.98, 0.20, 0.92, 0.96, 0.89, 0.76, 'g', 'g'],
    [-0.28, 0.20, 0.95, 1.40, 0.90, 0.60, 'g', 'p'], [0.30, 0.20, 0.96, 1.46, 0.90, 0.62, 'p', 'p'], [0.37, 0.20, 0.96, 1.46, 0.90, 0.62, 'g', 'p'], [1.12, 0.20, 0.98, 1.43, 0.90, 0.61, 'p', 'p'],
    [1.52, 0.20, 1.00, 1.36, 0.89, 0.60, 'p', 'g'], [1.98, 0.24, 0.98, 1.02, 0.86, 0.72, 'p', 'p'], [2.12, 0.30, 0.90, 0.92, 0.78, 0.66, 'p', 'p'],
  ], 0.42);
  return merge([body, ...wheels([-1.32, 1.30], 0.86, 0.32), slab(0.34, 0.12, 0.05, -0.56, 0.62, -2.08, [0.9, 0.9, 0.86], 0.9), slab(0.34, 0.12, 0.05, 0.56, 0.62, -2.08, [0.9, 0.9, 0.86], 0.9), slab(0.26, 0.16, 0.05, -0.62, 0.80, 2.09, [0.45, 0.01, 0.01], 0.8), slab(0.26, 0.16, 0.05, 0.62, 0.80, 2.09, [0.45, 0.01, 0.01], 0.8)]);
}

export function van(): THREE.BufferGeometry {
  const body = loft([
    [-2.60, 0.32, 0.80, 0.82, 0.80, 0.74, 'p', 'p'], [-2.45, 0.24, 0.98, 1.02, 0.94, 0.84, 'p', 'p'], [-2.00, 0.24, 1.12, 1.18, 0.97, 0.86, 'g', 'g'], [-1.25, 0.24, 1.15, 2.05, 0.98, 0.80, 'g', 'p'],
    [-0.70, 0.24, 1.18, 2.18, 0.98, 0.82, 'p', 'p'], [2.55, 0.24, 1.18, 2.18, 0.98, 0.82, 'p', 'p'], [2.62, 0.30, 1.10, 2.10, 0.94, 0.78, 'p', 'p'],
  ], 0.45);
  return merge([body, ...wheels([-1.72, 1.65], 0.94, 0.35), slab(0.3, 0.2, 0.05, -0.7, 0.85, -2.52, [0.9, 0.9, 0.86], 0.9), slab(0.3, 0.2, 0.05, 0.7, 0.85, -2.52, [0.9, 0.9, 0.86], 0.9), slab(0.12, 0.5, 0.05, -0.86, 1.2, 2.62, [0.45, 0.01, 0.01], 0.8), slab(0.12, 0.5, 0.05, 0.86, 1.2, 2.62, [0.45, 0.01, 0.01], 0.8)]);
}

/** Long vehicles: a rounded box with a band of windows. */
function coach(L: number, w: number, y0: number, belt: number, eaves: number, roof: number, pillar: number, nose: number): THREE.BufferGeometry {
  const st: Station[] = [], h = L / 2;
  st.push([-h, y0 + 0.15, belt, belt + (eaves - belt) * 0.82, w * 0.86, w * 0.76, 'g', 'g'], [-h + nose, y0, belt, eaves, w, w * 0.93, 'p', 'p']);
  const n = Math.max(2, Math.round((L - 2 * nose - 1) / pillar));
  for (let k = 0; k < n; k++) { const a = -h + nose + 0.5 + (k * (L - 2 * nose - 1)) / n, b = a + (L - 2 * nose - 1) / n; st.push([a, y0, belt, eaves, w, w * 0.93, 'g', 'p'], [b - 0.16, y0, belt, eaves, w, w * 0.93, 'p', 'p']); }
  st.push([h - nose, y0, belt, eaves, w, w * 0.93, 'g', 'p'], [h, y0 + 0.15, belt, belt + (eaves - belt) * 0.82, w * 0.86, w * 0.76, 'g', 'p']);
  return merge([loft(st, y0 + 0.22), slab(w * 1.6, roof - eaves + 0.04, L - 2 * nose - 0.3, 0, (eaves + roof) / 2, 0, [0.42, 0.43, 0.45], 0.2)]);
}
export const bus = () => merge([coach(12, 1.27, 0.34, 1.45, 2.85, 3.05, 1.6, 0.3), ...wheels([-3.4, 2.9], 1.22, 0.48)]);
/** A railway car; its paint comes in two bands. */
export function wagon(L = 17.6): THREE.BufferGeometry {
  const under = [slab(2.2, 0.55, L - 2.4, 0, 0.75, 0, [0.03, 0.03, 0.034], 0.1)];
  for (const z of [-L / 2 + 2.9, L / 2 - 2.9]) under.push(slab(2.0, 0.6, 2.7, 0, 0.42, z, [0.025, 0.025, 0.028], 0.1));
  return merge([coach(L, 1.36, 1.0, 2.05, 3.35, 3.62, 1.75, 0.25), ...under]);
}

// ------------------------------------------------------------------ lifts, hanging from the rope at y = 0

const rod = (a: V3, b: V3, r: number, c: V3, gloss = 0.5) => {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), g = new THREE.CylinderGeometry(r, r, d.length(), 8);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())).translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return tint(g, c[0], c[1], c[2], gloss);
};
const STEEL: V3 = [0.32, 0.33, 0.35];

/** A cabin for eight: rounded body, large curved windows, doors, hanger and grip. Travels along z. */
export function gondola(scale = 1): THREE.BufferGeometry {
  const w = 1.0, st: Station[] = [[-1.18, 0.30, 0.80, 1.55, 0.66, 0.52, 'g', 'p'], [-1.02, 0.12, 0.80, 1.86, 0.90, 0.72, 'p', 'p'], [-0.92, 0.10, 0.80, 1.90, w, 0.82, 'g', 'p'], [-0.10, 0.10, 0.80, 1.92, w, 0.84, 'p', 'p'], [0.10, 0.10, 0.80, 1.92, w, 0.84, 'g', 'p'], [0.92, 0.10, 0.80, 1.90, w, 0.82, 'p', 'p'], [1.02, 0.12, 0.80, 1.86, 0.90, 0.72, 'g', 'p'], [1.18, 0.30, 0.80, 1.55, 0.66, 0.52, 'g', 'p']];
  const body = loft(st, 0.34);
  body.scale(scale, scale, scale).translate(0, -3.95 * scale, 0);
  const top = (-3.95 + 1.92) * scale;
  return merge([body, slab(1.5 * scale, 0.10, 1.5 * scale, 0, top + 0.04, 0, STEEL, 0.4), rod([0, top, 0], [0.42 * scale, top + 0.5 * scale, 0], 0.055, STEEL), rod([0.42 * scale, top + 0.5 * scale, 0], [0.30 * scale, -0.25, 0], 0.055, STEEL), rod([0.30 * scale, -0.25, 0], [0, -0.05, 0], 0.05, STEEL), slab(0.16, 0.22, 0.9 * scale, 0, 0.02, 0, STEEL, 0.4), slab(0.12, 0.7, 1.7 * scale, -1.04 * scale, -3.3 * scale, 0, [0.25, 0.26, 0.28], 0.2), slab(0.12, 0.7, 1.7 * scale, 1.04 * scale, -3.3 * scale, 0, [0.25, 0.26, 0.28], 0.2)]);
}

/** The big cabin of an aerial tramway. */
export function tram(): THREE.BufferGeometry {
  const body = coach(7.2, 1.45, 0.1, 1.05, 2.45, 2.62, 1.3, 0.25);
  body.translate(0, -7.2, 0);
  return merge([body, rod([0, -4.7, -0.9], [0, -0.4, 0], 0.11, STEEL), rod([0, -4.7, 0.9], [0, -0.4, 0], 0.11, STEEL), slab(0.4, 0.45, 5.2, 0, -0.1, 0, STEEL, 0.4)]);
}

/** A chair for four. */
export function chair(): THREE.BufferGeometry {
  const pad: V3 = [0.05, 0.055, 0.065], w = 2.0;
  const list = [slab(w, 0.10, 0.52, 0, -2.75, 0.02, pad, 0.1), slab(w, 0.62, 0.09, 0, -2.38, 0.30, pad, 0.1), rod([-w / 2, -2.75, 0.3], [-w / 2, -1.75, 0.3], 0.035, STEEL), rod([w / 2, -2.75, 0.3], [w / 2, -1.75, 0.3], 0.035, STEEL), rod([-w / 2, -1.75, 0.3], [w / 2, -1.75, 0.3], 0.045, STEEL), rod([0, -1.75, 0.3], [0.25, -0.9, 0.1], 0.045, STEEL), rod([0.25, -0.9, 0.1], [0, -0.05, 0], 0.045, STEEL), slab(0.14, 0.2, 0.6, 0, 0.02, 0, STEEL, 0.4), rod([-w / 2, -2.5, -0.32], [w / 2, -2.5, -0.32], 0.025, STEEL), rod([-w / 2, -2.5, -0.32], [-w / 2, -2.2, 0.3], 0.025, STEEL), rod([w / 2, -2.5, -0.32], [w / 2, -2.2, 0.3], 0.025, STEEL), rod([-0.6, -3.15, -0.42], [0.6, -3.15, -0.42], 0.025, STEEL)];
  return merge(list);
}

// ------------------------------------------------------------------ boats

function hull(L: number, w: number, h: number, draft: number, col: V3, deck: V3): THREE.BufferGeometry {
  const H = new Hull(), n = 9, half = (t: number) => w * Math.min(1, Math.pow(Math.max(0, t) * 1.75, 0.62)) * (t > 0.8 ? 1 - (t - 0.8) * 0.7 : 1);
  const at = (k: number): { a: V3; b: V3; c: V3; d: V3 } => { const t = k / n, z = -L / 2 + t * L, x = half(t), top = h * (1.18 - 0.3 * Math.sin(Math.min(1, t * 1.3) * 1.57)); return { a: [-x, top, z], b: [-x * 0.62, -draft, z + (t < 0.2 ? (0.2 - t) * L * 0.45 : 0)], c: [x * 0.62, -draft, z + (t < 0.2 ? (0.2 - t) * L * 0.45 : 0)], d: [x, top, z] }; };
  for (let k = 0; k < n; k++) {
    const p = at(k), q = at(k + 1);
    H.quad(p.b, p.a, q.a, q.b, [...col, 0.6]); H.quad(p.d, p.c, q.c, q.d, [...col, 0.6]);
    H.quad(p.a, p.d, q.d, q.a, [...deck, 0.1]);
  }
  const e = at(n);
  H.quad(e.a, e.d, e.c, e.b, [...col, 0.6]);
  return H.geometry();
}

/** A sail: a thin triangle with belly, seen from both sides. */
function sail(foot: V3, head: V3, clew: V3, belly: number): THREE.BufferGeometry {
  const H = new Hull(), n = 5, pt = (i: number, j: number): V3 => { const v = i / n, u = (j / n) * (1 - v), q = [0, 1, 2].map((k) => foot[k] + (head[k] - foot[k]) * v + (clew[k] - foot[k]) * u) as V3; q[0] += belly * Math.sin(Math.PI * Math.min(1, u / Math.max(0.001, 1 - v))) * (1 - v) * 0.9; return q; };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = pt(i, j), b = pt(i, j + 1), c = pt(i + 1, j + 1), d = pt(i + 1, j); H.quad(a, b, c, d, [0.86, 0.86, 0.83, 0.07]); H.quad(d, c, b, a, [0.86, 0.86, 0.83, 0.07]); }
  return H.geometry();
}

export function sailboat(): THREE.BufferGeometry {
  const mast = new THREE.CylinderGeometry(0.05, 0.07, 10.4, 6); mast.translate(0, 5.9, -0.7);
  const boom = new THREE.CylinderGeometry(0.05, 0.05, 3.5, 6); boom.rotateX(Math.PI / 2).translate(0.55, 1.75, 1.05);
  return merge([hull(8.4, 1.35, 0.85, 0.35, [0.82, 0.82, 0.80], [0.42, 0.32, 0.20]), slab(1.4, 0.45, 2.6, 0, 1.05, -0.5, [0.80, 0.80, 0.78], 0.4), tint(mast, 0.55, 0.56, 0.58, 0.5), tint(boom, 0.55, 0.56, 0.58, 0.5), sail([0.05, 1.85, -0.62], [0, 10.9, -0.7], [1.05, 1.85, 2.75], 0.55), sail([0.02, 1.3, -4.0], [0, 9.2, -0.8], [0.95, 1.5, -0.4], 0.45)]);
}
export const motorboat = () => merge([hull(6.6, 1.15, 0.75, 0.3, [0.85, 0.85, 0.85], [0.70, 0.68, 0.62]), slab(1.5, 0.5, 0.1, 0, 1.05, -0.7, [0.02, 0.025, 0.03], 0.95), slab(1.6, 0.35, 1.4, 0, 0.85, 1.3, [0.30, 0.18, 0.09], 0.2), slab(0.4, 0.8, 0.35, 0, 0.7, 3.35, [0.04, 0.04, 0.045], 0.5)]);
/** The white passenger ships of the big lakes. */
export function ship(): THREE.BufferGeometry {
  const list = [hull(56, 5.4, 2.6, 1, [0.85, 0.85, 0.84], [0.45, 0.40, 0.33]), slab(9.4, 2.6, 40, 0, 3.6, 2, [0.85, 0.85, 0.84], 0.4), slab(9.5, 1.1, 38, 0, 3.8, 2, [0.02, 0.025, 0.03], 0.95), slab(8.6, 2.3, 27, 0, 6.1, 1, [0.85, 0.85, 0.84], 0.4), slab(8.7, 1.0, 25, 0, 6.3, 1, [0.02, 0.025, 0.03], 0.95), slab(9.0, 0.16, 31, 0, 7.35, 2, [0.8, 0.8, 0.78], 0.2), slab(4.6, 2.0, 4.2, 0, 8.4, -8.5, [0.85, 0.85, 0.84], 0.4), slab(4.7, 0.9, 4.3, 0, 8.6, -8.5, [0.02, 0.025, 0.03], 0.95)];
  const f = new THREE.CylinderGeometry(0.95, 1.1, 4.4, 14); f.translate(0, 9.6, 4);
  const band = new THREE.CylinderGeometry(1.0, 1.02, 1.1, 14); band.translate(0, 11, 4);
  const pole = new THREE.CylinderGeometry(0.06, 0.08, 6, 6); pole.translate(0, 6.2, 27);
  return merge([...list, tint(f, 0.75, 0.62, 0.05, 0.3), tint(band, 0.05, 0.05, 0.05, 0.3), tint(pole, 0.6, 0.6, 0.6, 0.3), slab(0.05, 1.8, 2.4, 0, 8.3, 28.2, [0.62, 0.02, 0.03], 0.02)]);
}
