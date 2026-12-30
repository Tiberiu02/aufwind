/**
 * Turns footprints from the map into buildings. A footprint is cut into rectangular wings, each
 * wing gets walls and a pitched roof with overhang, large and odd shapes get a flat roof. Windows,
 * planks and tiles are drawn by the shader, which only needs to know where on the wall it is.
 */
import { clamp, hash2, lerp } from '../core/math';

export type Pt = [number, number];
export interface Box { cx: number; cz: number; hl: number; hw: number; a: number }
export interface Plan { ring: Pt[]; boxes: Box[]; flat: boolean; area: number; h: number; known: boolean; colour: number; seed: number;
  /** Height of the walls and of the whole building. */
  eave: number; top: number }

export interface HouseMesh {
  position: Float32Array;
  /** Normal and a random number per house. */
  normal: Int8Array;
  /** Metres along the wall, metres up, length and height of the wall; on roofs along and down the slope. */
  wall: Float32Array;
  /** Colour (square root) and surface kind times 20. */
  color: Uint8Array;
  index: Uint32Array;
}
/** Where in `index` every house begins, and the end. */
export interface Row extends HouseMesh { from: Uint32Array }

/** 0 plaster, 1 timber, 2 clay tiles, 3 slate and sheet metal, 4 flat roof, 5 planks, 6 masonry. */
export const KIND = { plaster: 0, timber: 1, tiles: 2, sheet: 3, flat: 4, planks: 5, stone: 6 } as const;

export const area = (r: Pt[]) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[i][1] + r[j][1]); return a / 2; };

/** Smallest rectangle around points, tried along every edge. */
export function box(r: Pt[]): Box & { area: number } {
  let best: Box & { area: number } = { cx: 0, cz: 0, hl: 0, hw: 0, a: 0, area: Infinity };
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz);
    if (l < 0.6) continue;
    const c = dx / l, s = dz / l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of r) { const u = x * c + z * s, v = -x * s + z * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const A = (u1 - u0) * (v1 - v0);
    if (A < best.area) { const u = (u0 + u1) / 2, v = (v0 + v1) / 2; best = { cx: u * c - v * s, cz: u * s + v * c, hl: (u1 - u0) / 2, hw: (v1 - v0) / 2, a: Math.atan2(s, c), area: A }; }
  }
  if (best.hw > best.hl) best = { ...best, hl: best.hw, hw: best.hl, a: best.a + Math.PI / 2 };
  return best;
}

/** Part of a polygon on the left of a line through `o` along `d`. */
function clip(r: Pt[], o: Pt, d: Pt, sign: number): Pt[] {
  const out: Pt[] = [], side = (p: Pt) => sign * (d[0] * (p[1] - o[1]) - d[1] * (p[0] - o[0]));
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length], a = side(p), b = side(q);
    if (a >= -1e-6) out.push(p);
    if ((a > 1e-6 && b < -1e-6) || (a < -1e-6 && b > 1e-6)) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out;
}

/** Cut along the walls at inner corners until every part is close to a rectangle. */
function wings(r: Pt[], depth: number): Pt[][] {
  const A = Math.abs(area(r)), whole = box(r), fit = A / whole.area;
  if (depth === 0 || fit > 0.93 || r.length < 5) return [r];
  const turn = Math.sign(area(r));
  let best: Pt[][] | null = null, score = fit + 0.04;
  for (let i = 0; i < r.length; i++) {
    const a = r[(i + r.length - 1) % r.length], b = r[i], c = r[(i + 1) % r.length];
    if (((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * turn >= -0.02) continue; // an outer corner (z points down)
    for (const [p, q] of [[a, b], [b, c]] as const) {
      const d: Pt = [q[0] - p[0], q[1] - p[1]], one = clip(r, b, d, 1), two = clip(r, b, d, -1);
      if (one.length < 3 || two.length < 3) continue;
      const A1 = Math.abs(area(one)), A2 = Math.abs(area(two));
      if (Math.min(A1, A2) < 6) continue;
      const s = (A1 * (A1 / box(one).area) + A2 * (A2 / box(two).area)) / (A1 + A2);
      if (s > score) { score = s; best = [one, two]; }
    }
  }
  return best ? best.flatMap((p) => wings(p, depth - 1)) : [r];
}

/** Drop repeated points and points on straight walls. */
function tidy(r: Pt[]): Pt[] {
  let p = r.slice();
  if (p.length > 1 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 0.05) p.pop();
  for (let again = true; again && p.length > 3;) {
    again = false;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length], ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const bend = Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) / (ab * bc + 1e-6);
      if (ab < 0.7 || (bend < 0.06 && ab > 0)) { p = p.filter((_, k) => k !== i); again = true; break; }
    }
  }
  return p;
}

export function plan(raw: Pt[], h: number, known: boolean, colour: number, seed: number): Plan | null {
  const ring = tidy(raw), A = Math.abs(area(ring));
  if (ring.length < 3 || A < 9) return null;
  if (area(ring) < 0) ring.reverse();
  const parts = A < 1400 ? wings(ring, 3) : [ring], boxes = parts.map((p) => ({ b: box(p), A: Math.abs(area(p)) }));
  const fit = boxes.reduce((s, x) => s + (x.A * x.A) / x.b.area, 0) / boxes.reduce((s, x) => s + x.A, 0);
  const flat = A > 1000 || fit < 0.74 || (known && h > 17) || (A > 420 && hash2(seed, 3) < 0.4);
  const q = (k: number) => hash2(seed, k, 77), widest = Math.max(...boxes.map((x) => x.b.hw));
  let eave: number;
  if (known) eave = Math.max(2.3, h * (flat ? 1 : 0.76)); else {
    const storeys = A < 42 ? 0.85 : A < 75 ? 1.3 + 0.7 * q(2) : A < 330 ? 2 + (q(2) < 0.35 ? 1 : 0) : A < 1000 ? 3 + (q(2) < 0.3 ? 1 : 0) : 2.2 + 1.2 * q(2);
    eave = storeys * 2.75 + 0.3;
  }
  return { eave, top: flat ? eave + 0.6 : eave + widest * 0.5, ring, boxes: (flat ? [box(ring)] : boxes.map((x) => x.b)).map(({ cx, cz, hl, hw, a }) => ({ cx, cz, hl, hw, a })), flat, area: A, h, known, colour, seed };
}

class Mesh {
  p: number[] = [];
  n: number[] = [];
  w: number[] = [];
  c: number[] = [];
  i: number[] = [];
  seed = 0;
  /** A flat polygon; `w` holds along, up, length and height for every corner. */
  face(pts: [number, number, number][], n: [number, number, number], w: [number, number, number, number][], col: [number, number, number], kind: number) {
    const o = this.p.length / 3, m = 1 / (Math.hypot(...n) || 1);
    pts.forEach((q, k) => {
      this.p.push(q[0], q[1], q[2]);
      this.n.push(n[0] * m * 127, n[1] * m * 127, n[2] * m * 127, this.seed);
      this.w.push(...w[k]);
      this.c.push(col[0], col[1], col[2], kind * 20);
    });
    for (let k = 1; k + 1 < pts.length; k++) {
      // the order of corners follows the normal
      const a = pts[0], b = pts[k], c = pts[k + 1], x = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), z = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (x * n[0] + y * n[1] + z * n[2] >= 0) this.i.push(o, o + k, o + k + 1); else this.i.push(o, o + k + 1, o + k);
    }
  }
}

/** Ear clipping, good enough for footprints. Returns corner numbers. */
function triangles(r: Pt[]): number[] {
  const idx = r.map((_, i) => i), out: number[] = [], cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]), s = 1;
  let guard = 0;
  while (idx.length > 3 && guard++ < 400) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (cross(r[a], r[b], r[c]) * s < 1e-9) continue;
      if (idx.some((k) => k !== a && k !== b && k !== c && cross(r[a], r[b], r[k]) * s > 0 && cross(r[b], r[c], r[k]) * s > 0 && cross(r[c], r[a], r[k]) * s > 0)) continue;
      out.push(a, b, c);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  for (let k = 1; k + 1 < idx.length; k++) out.push(idx[0], idx[k], idx[k + 1]);
  return out;
}

const lin = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => Math.pow(v / 255, 2.2)) as [number, number, number];
const store = (c: [number, number, number], k = 1) => c.map((v) => clamp(Math.sqrt(v * k) * 255, 0, 255)) as [number, number, number];
const PLASTER = [0xf1ece0, 0xe9e2d0, 0xf4f2ec, 0xe4d9c0, 0xded8cc, 0xefe3c9, 0xe8d3b8, 0xd9d6cf, 0xf0e6da].map(lin);
const TIMBER = [0x6b4429, 0x7d5535, 0x57361f, 0x8a6442, 0x4a2f1e, 0x725038].map(lin);

/** What the walls of a house are made of. The same house always looks the same. */
export function dress(seed: number, A: number, flat: boolean, colour: number, alpine: boolean) {
  const q = (k: number) => hash2(seed, k, 77), timber = alpine && !flat && A < 420 && q(3) < (A < 42 ? 0.95 : 0.6);
  let wall = timber ? TIMBER[(q(4) * TIMBER.length) | 0] : PLASTER[(q(4) * PLASTER.length) | 0];
  if (colour >= 0 && !timber) { const c = lin(colour), k = Math.max(...c) < 0.2 ? 0.7 : 0.35; wall = [lerp(c[0], wall[0], k), lerp(c[1], wall[1], k), lerp(c[2], wall[2], k)]; }
  return { seed: q(1) * 254 - 127, timber, wall: store(wall, 0.88 + 0.2 * q(5)), stone: store(lin(0xb9b2a6), 0.9 + 0.2 * q(5)) };
}

/** Roof colour as the photo shows it, kept to what roofs are made of. */
export function roofing(R: number, G: number, B: number) {
  let r = Math.pow(R / 255, 2.2) * 1.2, g = Math.pow(G / 255, 2.2) * 1.2, b = Math.pow(B / 255, 2.2) * 1.2;
  if (g > r * 0.98 && g > b) { const l = (r + g + b) / 3; r = l * 1.35; g = l * 0.92; b = l * 0.72; } // a tree over the roof
  const l = Math.max(0.02, 0.3 * r + 0.6 * g + 0.1 * b), fix = clamp(l, 0.045, 0.32) / l;
  return { colour: store([r * fix, g * fix, b * fix]), clay: r / Math.max(b, 0.01) > 1.35 };
}
/** Boards along the eaves. */
export const boards = (alpine: boolean) => store(alpine ? lin(0x6a4a30) : lin(0xb8b0a4));
export const CHIMNEY = store(lin(0xa89f92), 0.8);

/**
 * @param ground per building: height at its middle, height at its lowest corner
 * @param roofs per building: colour of the roof in the photo, sRGB
 */
export function raise(plans: Plan[], ground: Float32Array, roofs: Uint8Array, alpine: boolean): Row {
  const m = new Mesh(), from = new Uint32Array(plans.length + 1);
  plans.forEach((b, i) => {
    from[i] = m.i.length;
    const q = (k: number) => hash2(b.seed, k, 77), y0 = ground[i * 2], low = ground[i * 2 + 1] - 0.8;
    const look = dress(b.seed, b.area, b.flat, b.colour, alpine), { timber, wall: wallCol, stone } = look, y = y0 + 0.12, H = b.eave, shed = b.area < 42;
    m.seed = look.seed;
    const { colour: roofCol, clay } = roofing(roofs[i * 3], roofs[i * 3 + 1], roofs[i * 3 + 2]), roofKind = b.flat ? KIND.flat : clay ? KIND.tiles : KIND.sheet;

    const ring = b.ring, n = ring.length;
    // ---- walls; on the uphill side they start in the slope
    for (let k = 0; k < n; k++) {
      const p = ring[k], e = ring[(k + 1) % n], len = Math.hypot(e[0] - p[0], e[1] - p[1]);
      const nx = (e[1] - p[1]) / len, nz = -(e[0] - p[0]) / len, top = b.flat ? H + 0.55 : H;
      // chalets stand on a plastered ground floor
      const split = timber && H > 4 ? 2.45 : 0;
      const quad = (v0: number, v1: number, col: [number, number, number], kind: number) => m.face([[p[0], y + v0, p[1]], [e[0], y + v0, e[1]], [e[0], y + v1, e[1]], [p[0], y + v1, p[1]]], [nx, 0, nz], [[0, v0, len, top], [len, v0, len, top], [len, v1, len, top], [0, v1, len, top]], col, kind);
      if (split) { quad(low - y, split, stone, KIND.plaster); quad(split, top, wallCol, KIND.timber); } else quad(low - y, top, wallCol, timber ? KIND.timber : KIND.plaster);
    }
    if (b.flat) {
      const tri = triangles(ring), o = m.p.length / 3;
      ring.forEach(([x, z]) => { m.p.push(x, y + H + 0.1, z); m.n.push(0, 127, 0, m.seed); m.w.push(x, z, 10, 10); m.c.push(...roofCol, roofKind * 20); });
      for (let k = 0; k < tri.length; k += 3) m.i.push(o + tri[k], o + tri[k + 2], o + tri[k + 1]);
      if (b.area > 260) for (let k = 0; k < Math.min(5, b.area / 350); k++) { // lift heads and vents
        const c = b.boxes[0], u = (q(20 + k) - 0.5) * c.hl, v = (q(30 + k) - 0.5) * c.hw, cs = Math.cos(c.a), sn = Math.sin(c.a);
        block(m, c.cx + u * cs - v * sn, y + H, c.cz + u * sn + v * cs, 0.8 + 1.6 * q(40 + k), 0.7 + 0.9 * q(50 + k), 0.8 + 1.3 * q(60 + k), c.a, store([0.36, 0.36, 0.36]), KIND.stone);
      }
      return;
    }
    // ---- pitched roofs, one per wing
    const slope = alpine ? 0.36 + 0.2 * q(6) : 0.45 + 0.35 * q(6), widest = Math.max(...b.boxes.map((x) => x.hw));
    b.boxes.forEach((c, k) => {
      const cs = Math.cos(c.a), sn = Math.sin(c.a), at = (u: number, v: number, h: number): [number, number, number] => [c.cx + u * cs - v * sn, h, c.cz + u * sn + v * cs], dir = (u: number, v: number, h: number): [number, number, number] => [u * cs - v * sn, h, u * sn + v * cs];
      const over = shed ? 0.35 : alpine ? 0.75 + 0.45 * q(7) : 0.45, side = shed ? 0.3 : alpine ? 0.7 + 0.5 * q(8) : 0.35, th = 0.2;
      const rise = c.hw * slope, hip = !alpine && c.hl < c.hw * 2.2 && q(9) < 0.4 ? 1 : 0, base = y + H - (widest - c.hw) * 0, ridge = base + rise;
      const L = c.hl + side, W = c.hw + over, drop = over * slope, sl = Math.hypot(W, rise + drop), hl = hip ? Math.max(0.2, c.hl - c.hw) : L;
      for (const s of [-1, 1]) {
        const n2 = dir(0, s * slope, 1), a = at(-hl, 0, ridge + th), d = at(hl, 0, ridge + th), e = at(L, s * W, base - drop + th), f = at(-L, s * W, base - drop + th);
        m.face([a, d, e, f], n2, [[-hl, 0, 2 * L, sl], [hl, 0, 2 * L, sl], [L, sl, 2 * L, sl], [-L, sl, 2 * L, sl]], roofCol, roofKind);
        // the underside, seen from the ground, and the board along the eaves
        m.face([at(-hl, 0, ridge), at(hl, 0, ridge), at(L, s * W, base - drop), at(-L, s * W, base - drop)], dir(0, -s * slope, -1), [[-hl, 0, 2 * L, 9], [hl, 0, 2 * L, 9], [L, sl, 2 * L, 9], [-L, sl, 2 * L, 9]], store(alpine ? lin(0x7a5638) : lin(0xcfc6b8)), KIND.planks);
        m.face([at(-L, s * W, base - drop), at(L, s * W, base - drop), e, f], dir(0, s, 0), [[0, 0, 2 * L, 1], [2 * L, 0, 2 * L, 1], [2 * L, th, 2 * L, 1], [0, th, 2 * L, 1]], store(alpine ? lin(0x6a4a30) : lin(0xb8b0a4)), KIND.planks);
        if (hip) {
          const p = at(s * hl, 0, ridge + th), u = at(s * L, -W, base - drop + th), v = at(s * L, W, base - drop + th);
          m.face([p, u, v], dir(s * slope, 0, 1), [[0, 0, 2 * W, sl], [-W, sl, 2 * W, sl], [W, sl, 2 * W, sl]], roofCol, roofKind);
          m.face([at(s * L, -W, base - drop), at(s * L, W, base - drop), v, u], dir(s, 0, 0), [[0, 0, 2 * W, 1], [2 * W, 0, 2 * W, 1], [2 * W, th, 2 * W, 1], [0, th, 2 * W, 1]], store(lin(0xb8b0a4)), KIND.planks);
        } else {
          // gable wall and its barge boards
          const w = c.hw, top = H + rise;
          m.face([at(s * c.hl, -w, base), at(s * c.hl, w, base), at(s * c.hl, 0, ridge)], dir(s, 0, 0), [[0, H, 2 * w, top], [2 * w, H, 2 * w, top], [w, H + rise, 2 * w, top]], wallCol, timber ? KIND.timber : KIND.plaster);
          for (const z of [-1, 1]) m.face([at(s * L, 0, ridge), at(s * L, z * W, base - drop), at(s * L, z * W, base - drop + th), at(s * L, 0, ridge + th)], dir(s, 0, 0), [[0, 0, sl, 1], [sl, 0, sl, 1], [sl, th, sl, 1], [0, th, sl, 1]], store(alpine ? lin(0x6a4a30) : lin(0xb8b0a4)), KIND.planks);
        }
      }
      if (k === 0 && !shed) {
        const u = (q(10) - 0.5) * c.hl, v = (q(11) < 0.5 ? -1 : 1) * c.hw * 0.22, h = 1.0 + 0.5 * q(12), foot = ridge - Math.abs(v) * slope - 0.3, p = at(u, v, foot);
        block(m, p[0], p[1], p[2], 0.34, h + 0.3, 0.42, c.a, store(lin(0xc9c0b2), 0.7), KIND.stone);
        block(m, p[0], p[1] + h + 0.36, p[2], 0.44, 0.09, 0.52, c.a, store(lin(0x8a8078), 0.7), KIND.stone);
      }
      // ---- balconies along the gable that looks into the valley
      if (k === 0 && timber && H > 4.6 && c.hw > 2.6) {
        const s = Math.sin(c.a) >= 0 ? 1 : -1, deep = 1.05, col = store(TIMBER[(q(13) * TIMBER.length) | 0], 1.15), w = c.hw * 0.92;
        for (let fl = 1; fl * 2.75 + 1.2 < H + rise * 0.35; fl++) {
          const h = y + fl * 2.75 - 0.06, half = fl * 2.75 + 1 > H ? w * 0.55 : w, x0 = s * c.hl, x1 = s * (c.hl + deep);
          m.face([at(x0, -half, h), at(x1, -half, h), at(x1, half, h), at(x0, half, h)], [0, 1, 0], [[0, 0, 9, 9], [1, 0, 9, 9], [1, 1, 9, 9], [0, 1, 9, 9]], col, KIND.planks);
          m.face([at(x0, -half, h - 0.14), at(x1, -half, h - 0.14), at(x1, half, h - 0.14), at(x0, half, h - 0.14)], [0, -1, 0], [[0, 0, 9, 9], [1, 0, 9, 9], [1, 1, 9, 9], [0, 1, 9, 9]], col, KIND.planks);
          m.face([at(x1, -half, h - 0.14), at(x1, half, h - 0.14), at(x1, half, h + 0.98), at(x1, -half, h + 0.98)], dir(s, 0, 0), [[0, 0, 2 * half, 2], [2 * half, 0, 2 * half, 2], [2 * half, 1.1, 2 * half, 2], [0, 1.1, 2 * half, 2]], col, KIND.planks);
          for (const z of [-1, 1]) m.face([at(x0, z * half, h - 0.14), at(x1, z * half, h - 0.14), at(x1, z * half, h + 0.98), at(x0, z * half, h + 0.98)], dir(0, z, 0), [[0, 0, deep, 2], [deep, 0, deep, 2], [deep, 1.1, deep, 2], [0, 1.1, deep, 2]], col, KIND.planks);
        }
      }
    });
  });
  from[plans.length] = m.i.length;
  return { position: new Float32Array(m.p), normal: new Int8Array(m.n), wall: new Float32Array(m.w), color: new Uint8Array(m.c), index: new Uint32Array(m.i), from };
}

/** An upright box: middle of its foot, half sizes, turned by `a`. */
function block(m: Mesh, x: number, y: number, z: number, hx: number, h: number, hz: number, a: number, col: [number, number, number], kind: number) {
  const c = Math.cos(a), s = Math.sin(a), at = (u: number, v: number, w: number): [number, number, number] => [x + u * c - v * s, y + w, z + u * s + v * c];
  for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const p: [number, number, number][] = u ? [at(u * hx, -hz, 0), at(u * hx, hz, 0), at(u * hx, hz, h), at(u * hx, -hz, h)] : [at(-hx, v * hz, 0), at(hx, v * hz, 0), at(hx, v * hz, h), at(-hx, v * hz, h)];
    m.face(p, [u * c - v * s, 0, u * s + v * c], [[0, 0, 1, h], [1, 0, 1, h], [1, h, 1, h], [0, h, 1, h]], col, kind);
  }
  m.face([at(-hx, -hz, h), at(hx, -hz, h), at(hx, hz, h), at(-hx, hz, h)], [0, 1, 0], [[0, 0, 1, 1], [1, 0, 1, 1], [1, 1, 1, 1], [0, 1, 1, 1]], col, kind);
}
