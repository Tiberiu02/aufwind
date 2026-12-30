/**
 * Surveyed buildings, as swisstopo models them, turned into what the house shader draws. The
 * survey has every surface twice, cut into many thin triangles; here the pieces of one plane are
 * joined again, and what nobody can see is left out: floors, attics, the undersides of roofs.
 */
import earcut from 'three/src/extras/lib/earcut.js';
import { hash2 } from '../core/math';
import { KIND, area as ringArea, box, type Box, type HouseMesh, type Pt } from './houses';

/** Triangles of one surface colour: points in local metres (x east, y up, z south), corners, and the building of every point. */
export interface Part { roof: boolean; p: Float64Array; index: Uint32Array; id: Float32Array }

export interface SolidMesh extends HouseMesh {
  /** Per building: middle x, z, ground, top, eaves, floor area, first point, end of its points. */
  info: Float32Array;
  /** Per building four places on its roof, x, z. */
  tips: Float32Array;
  /** Per building the rectangle around it: cx, cz, half length, half width, angle. */
  boxes: Float32Array;
  /** Where houses stand, on a grid. */
  mask: Mask;
}
export interface Mask { x: number; z: number; w: number; h: number; on: Uint8Array }
/** Side of a cell of that grid, m. */
export const MASK = 1.5;
export const INFO = 8;

type V3 = [number, number, number];
const TOL = 0.02;

/** Pieces of one plane that hang together, as outlines (the first runs around the outside, the others are holes) or, if that fails, as they came. */
interface Face { n: V3; loops: V3[][]; tris: V3[] | null }

/** @param tri corners of triangles, three points each */
export function faces(tri: V3[][]): Face[] {
  // ---- shared corners
  const ids = new Map<string, number>(), pts: V3[] = [], T: [number, number, number][] = [], N: V3[] = [], D: number[] = [];
  const at = (p: V3) => {
    const x = Math.round(p[0] / TOL), y = Math.round(p[1] / TOL), z = Math.round(p[2] / TOL);
    let i = ids.get(`${x},${y},${z}`);
    if (i !== undefined) return i;
    i = pts.length;
    pts.push(p);
    ids.set(`${x},${y},${z}`, i);
    return i;
  };
  const had = new Set<string>(); // the survey holds every surface twice
  for (const t of tri) {
    const a = at(t[0]), b = at(t[1]), c = at(t[2]);
    if (a === b || b === c || c === a) continue;
    const low = Math.min(a, b, c), key = low === a ? `${a},${b},${c}` : low === b ? `${b},${c},${a}` : `${c},${a},${b}`;
    if (had.has(key)) continue;
    had.add(key);
    const A = pts[a], B = pts[b], C = pts[c], ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const n: V3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n);
    if (l < 0.004) continue;
    T.push([a, b, c]);
    N.push([n[0] / l, n[1] / l, n[2] / l]);
    D.push(l / 2);
  }
  // ---- planes, the large pieces first: thin ones do not know their direction well
  const order = T.map((_, i) => i).sort((i, j) => D[j] - D[i]), planes: { n: V3; d: number; t: number[] }[] = [];
  for (const i of order) {
    const n = N[i], [a, b, c] = T[i];
    let home = null;
    for (const q of planes) {
      if (q.n[0] * n[0] + q.n[1] * n[1] + q.n[2] * n[2] < (D[i] > 0.5 ? 0.9995 : 0.99)) continue;
      const off = (k: number) => Math.abs(q.n[0] * pts[k][0] + q.n[1] * pts[k][1] + q.n[2] * pts[k][2] - q.d);
      if (off(a) < 0.05 && off(b) < 0.05 && off(c) < 0.05) { home = q; break; }
    }
    if (home) home.t.push(i); else planes.push({ n, d: n[0] * pts[a][0] + n[1] * pts[a][1] + n[2] * pts[a][2], t: [i] });
  }
  const out: Face[] = [];
  for (const q of planes) {
    const loops = outline(q.t.map((i) => T[i]), pts, q.n);
    const whole = q.t.reduce((s, i) => s + D[i], 0);
    const raw = (): Face => ({ n: q.n, loops: [], tris: q.t.flatMap((i) => T[i].map((k) => pts[k])) });
    if (!loops) { out.push(raw()); continue; }
    // ---- outer edges and holes
    const [e, f] = axes(q.n), size = (l: V3[]) => { let a = 0; for (let i = 0, j = l.length - 1; i < l.length; j = i++) a += dot(l[j], e) * dot(l[i], f) - dot(l[i], e) * dot(l[j], f); return a / 2; };
    const S = loops.map((l) => ({ l, a: size(l) })), outer = S.filter((x) => x.a > 0.01).sort((x, y) => x.a - y.a).map((x) => ({ ...x, holes: [] as V3[][] }));
    if (Math.abs(S.reduce((s, x) => s + x.a, 0) - whole) > 0.02 * whole + 0.05) { out.push(raw()); continue; }
    for (const h of S) {
      if (h.a > -0.01) continue;
      const u = dot(h.l[0], e), v = dot(h.l[0], f);
      outer.find((o) => o.a > -h.a && holds(o.l, e, f, u, v))?.holes.push(h.l);
    }
    // the second one may have been cut into other triangles
    const middle = (l: V3[]) => l.reduce((s, p) => [s[0] + p[0] / l.length, s[1] + p[1] / l.length, s[2] + p[2] / l.length], [0, 0, 0]);
    outer.forEach((o, i) => {
      const m = middle(o.l), twin = outer[i - 1], w = twin && middle(twin.l);
      if (twin && Math.abs(twin.a - o.a) < 0.002 * o.a && Math.hypot(m[0] - w[0], m[1] - w[1], m[2] - w[2]) < 0.02) return;
      out.push({ n: q.n, loops: [o.l, ...o.holes], tris: null });
    });
  }
  return out;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Two directions in a plane: level, and up the slope. */
function axes(n: V3): [V3, V3] {
  const l = Math.hypot(n[0], n[2]);
  if (l < 1e-3) return n[1] > 0 ? [[1, 0, 0], [0, 0, -1]] : [[1, 0, 0], [0, 0, 1]];
  const e: V3 = [n[2] / l, 0, -n[0] / l];
  return [e, [n[1] * e[2] - n[2] * e[1], n[2] * e[0] - n[0] * e[2], n[0] * e[1] - n[1] * e[0]]];
}
function holds(l: V3[], e: V3, f: V3, u: number, v: number) {
  let c = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const ui = dot(l[i], e), vi = dot(l[i], f), uj = dot(l[j], e), vj = dot(l[j], f);
    if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) c = !c;
  }
  return c;
}

/** The edges that no neighbour in the same plane shares, joined to loops. */
function outline(T: [number, number, number][], pts: V3[], n: V3): V3[][] | null {
  const big = pts.length + 1;
  const gather = (list: Iterable<[number, number]>) => {
    const left = new Map<number, number>(); // edges a to b, and how often
    for (const [a, b] of list) {
      const back = b * big + a, m = left.get(back) ?? 0;
      if (m > 1) left.set(back, m - 1); else if (m === 1) left.delete(back); else left.set(a * big + b, (left.get(a * big + b) ?? 0) + 1);
    }
    return [...left].flatMap(([k, m]) => Array.from({ length: m }, (): [number, number] => [Math.floor(k / big), k % big]));
  };
  let edges = gather(T.flatMap(([a, b, c]): [number, number][] => [[a, b], [b, c], [c, a]]));
  if (edges.length > 700) return null;
  // Corners of neighbours that lie on an edge divide it; then the halves cancel as well.
  const corners = [...new Set(edges.flat())];
  edges = gather(edges.flatMap(([a, b]) => {
    const A = pts[a], B = pts[b], d: V3 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], l2 = dot(d, d), on: [number, number][] = [];
    for (const k of corners) {
      if (k === a || k === b) continue;
      const p = pts[k], t = ((p[0] - A[0]) * d[0] + (p[1] - A[1]) * d[1] + (p[2] - A[2]) * d[2]) / l2;
      if (t <= 0 || t >= 1) continue;
      if (Math.hypot(p[0] - A[0] - d[0] * t, p[1] - A[1] - d[1] * t, p[2] - A[2] - d[2] * t) < TOL) on.push([t, k]);
    }
    if (!on.length) return [[a, b] as [number, number]];
    on.sort((p, q) => p[0] - q[0]);
    const way = [a, ...on.map((o) => o[1]), b];
    return way.slice(1).map((k, i): [number, number] => [way[i], k]);
  }));
  const from = new Map<number, number[]>();
  for (const [a, b] of edges) { const l = from.get(a); if (l) l.push(b); else from.set(a, [b]); }
  const loops: V3[][] = [], [e, f] = axes(n);
  for (;;) {
    const first = from.keys().next();
    if (first.done) break;
    const loop = [first.value];
    for (let here = first.value, came = -1; ;) {
      const next = from.get(here);
      if (!next) return null;
      let pick = 0;
      if (next.length > 1 && came >= 0) {
        // where loops touch: the sharpest turn to the left keeps them apart
        const p = pts[here], q = pts[came], back = Math.atan2(dot(q, f) - dot(p, f), dot(q, e) - dot(p, e));
        let best = Infinity;
        next.forEach((k, i) => { const w = pts[k], a = Math.atan2(dot(w, f) - dot(p, f), dot(w, e) - dot(p, e)), turn = (((back - a) % 6.2831853) + 6.2831853) % 6.2831853 || 6.2831853; if (turn < best) { best = turn; pick = i; } });
      }
      const [to] = next.splice(pick, 1);
      if (!next.length) from.delete(here);
      if (to === loop[0]) break;
      loop.push(to);
      came = here; here = to;
      if (loop.length > 3000) return null;
    }
    // points on straight edges
    const l = loop.filter((k, i) => {
      const a = pts[loop[(i + loop.length - 1) % loop.length]], b = pts[loop[(i + 1) % loop.length]], p = pts[k], d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], m = Math.hypot(...d);
      if (m < 1e-6) return true;
      const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / (m * m);
      return t < 0 || t > 1 || Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t, p[2] - a[2] - d[2] * t) > 0.015;
    });
    if (l.length > 2) loops.push(l.map((k) => pts[k]));
  }
  return loops;
}

/** Corners of the triangles that fill a face. */
function filled(f: Face): V3[] {
  if (f.tris) return f.tris;
  const [e, u] = axes(f.n), flat: number[] = [], holes: number[] = [], all: V3[] = [];
  f.loops.forEach((l, k) => { if (k) holes.push(all.length); for (const p of l) { all.push(p); flat.push(dot(p, e), dot(p, u)); } });
  const t = earcut(flat, holes, 2);
  // the order of corners follows the normal
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i] * 2, t[i + 1] * 2, t[i + 2] * 2];
    if ((flat[b] - flat[a]) * (flat[c + 1] - flat[a + 1]) - (flat[b + 1] - flat[a + 1]) * (flat[c] - flat[a]) < 0) [t[i + 1], t[i + 2]] = [t[i + 2], t[i + 1]];
  }
  return t.map((i) => all[i]);
}

function hull(p: Pt[]): Pt[] {
  const s = p.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (q: Pt[]) => { const h: Pt[] = []; for (const c of q) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], c) <= 0) h.pop(); h.push(c); } h.pop(); return h; };
  return [...half(s), ...half(s.reverse())];
}

/**
 * @param ground height of the ground at every building, NaN where it is not known
 * @param under the ground in a place, for those
 * @param keep whether something may stand there, for the strips of launch and landing
 */
export function rebuild(parts: Part[], ground: number[], under: (x: number, z: number) => number, keep: (ring: Pt[]) => boolean): SolidMesh {
  const P: number[] = [], N: number[] = [], W: number[] = [], C: number[] = [], I: number[] = [], info: number[] = [], tips: number[] = [], boxes: number[] = [], floors: V3[][] = [];
  const soup = ground.map(() => [[], []] as [V3[][], V3[][]]);
  for (const q of parts) for (let i = 0; i < q.index.length; i += 3) {
    const v = (k: number): V3 => { const o = q.index[i + k] * 3; return [q.p[o], q.p[o + 1], q.p[o + 2]]; };
    soup[Math.round(q.id[q.index[i]])]?.[q.roof ? 0 : 1].push([v(0), v(1), v(2)]);
  }
  soup.forEach(([red, grey], b) => {
    const walls = faces(grey), roofs = faces(red), foot: Pt[] = [];
    let base = 0;
    const floor: V3[] = [];
    for (const f of walls) { const t = filled(f); f.tris = t; if (f.n[1] < -0.9) { for (let i = 0; i < t.length; i += 3) base += tri3(t, i); floor.push(...t); } for (const p of t) foot.push([p[0], p[2]]); }
    if (foot.length < 3) for (const f of roofs) for (const p of filled(f)) foot.push([p[0], p[2]]);
    if (foot.length < 3) return;
    const ring = hull(foot);
    if (ring.length < 3 || !keep(ring)) return;
    let low = Infinity;
    for (const f of walls) for (const p of f.tris!) low = Math.min(low, p[1]);
    const A = base || Math.abs(ringArea(ring)), r: Box = box(ring), g = Number.isFinite(ground[b]) ? ground[b] : Math.max(low, Math.min(low + 8, under(r.cx, r.cz))), start = P.length / 3;
    let top = -Infinity, eave = Infinity;
    const seen = new Map<string, number>(); // corners that are the same in every respect are kept once
    const put = (p: V3, n: V3, u: number, v: number, l: number, t: number, kind: number) => {
      const key = `${p[0].toFixed(2)},${p[1].toFixed(2)},${p[2].toFixed(2)},${u.toFixed(1)},${v.toFixed(1)},${kind},${Math.round(n[0] * 40)},${Math.round(n[1] * 40)},${Math.round(n[2] * 40)}`, had = seen.get(key);
      if (had !== undefined) { I.push(had); return; }
      seen.set(key, P.length / 3);
      I.push(P.length / 3);
      P.push(...p); N.push(n[0] * 127, n[1] * 127, n[2] * 127, 0); W.push(u, v, l, t); C.push(200, 200, 200, kind * 20);
      top = Math.max(top, p[1]);
    };
    // ---- roofs
    let cover = 0;
    const spots: { a: number; x: number; z: number }[] = [];
    let ridge: { p: V3; n: V3; a: number } | null = null;
    for (const f of roofs) {
      const t = (f.tris = filled(f)), [e, up] = axes(f.n);
      if (f.n[1] <= 0.06) { // the boards along the edges and underneath
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity;
        for (const p of t) { const u = dot(p, e); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, p[1]); }
        if (u1 - u0 < 0.6) continue; // nobody misses the short ones
        for (const p of t) put(p, f.n, dot(p, e) - u0, f.n[1] < -0.06 ? dot(p, up) : p[1] - v0, u1 - u0, 1, KIND.planks);
        continue;
      }
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, a = 0, x = 0, z = 0, best = 0;
      for (const p of t) { const u = dot(p, e), v = dot(p, up); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      for (let i = 0; i < t.length; i += 3) { const s = tri3(t, i); a += s * f.n[1]; if (s > best) { best = s; x = (t[i][0] + t[i + 1][0] + t[i + 2][0]) / 3; z = (t[i][2] + t[i + 1][2] + t[i + 2][2]) / 3; } }
      cover += a;
      spots.push({ a, x, z });
      const flat = f.n[1] > 0.985, mid = (u0 + u1) / 2;
      // solar panels need a roof of a simple shape on a house of usual size
      const plain = A < 700 && a / f.n[1] > 0.85 * (u1 - u0) * (v1 - v0);
      for (const p of t) if (flat) put(p, f.n, p[0], p[2], 10, 10, KIND.flat); else put(p, f.n, dot(p, e) - mid, v1 - dot(p, up), u1 - u0, plain ? v1 - v0 : 0, KIND.tiles);
      if (!flat && a > 14 && (!ridge || a > ridge.a)) {
        // a place just below the ridge
        const h = v1 - 0.75, across: number[] = [];
        for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) { const p = t[i + k], q = t[i + ((k + 1) % 3)], vp = dot(p, up), vq = dot(q, up); if (vp > h !== vq > h) across.push(dot(p, e) + ((h - vp) / (vq - vp)) * (dot(q, e) - dot(p, e))); }
        if (across.length > 1) {
          const lo = Math.min(...across), hi = Math.max(...across), u = lo + (hi - lo) * (0.25 + 0.5 * hash2(Math.round(r.cx * 7), Math.round(r.cz * 7), 3)), d = dot(t[0], f.n);
          if (hi - lo > 2.5) ridge = { a, n: f.n, p: [e[0] * u + up[0] * h + f.n[0] * d, e[1] * u + up[1] * h + f.n[1] * d, e[2] * u + up[2] * h + f.n[2] * d] };
        }
      }
    }
    // ---- walls, and what the survey calls a wall but lies open to the sky
    const fronts = facades(walls, [r.cx, g, r.cz]);
    for (const f of walls) {
      const t = f.tris!;
      if (f.n[1] < -0.3) {
        // floors are of interest only where one can walk or fly below them
        if (t[0][1] > g + 1.6) for (const p of t) put(p, f.n, p[0], p[2], 10, 10, KIND.flat);
        continue;
      }
      if (f.n[1] > 0.3) {
        if (cover < A * 0.6) { let s = 0; for (let i = 0; i < t.length; i += 3) s += tri3(t, i) * f.n[1]; for (const p of t) put(p, f.n, p[0], p[2], 10, 10, KIND.flat); spots.push({ a: s, x: t[0][0], z: t[0][2] }); }
        continue;
      }
      const { e, u0, u1, y1, cut } = fronts.get(f)!, L = u1 - u0;
      if (y1 < g - 0.3 || L < 0.05) continue; // in the ground
      const whole = cut > y1 - 0.2; // windows go up to the eaves; above them is the gable
      if (L > 4) eave = Math.min(eave, cut);
      for (let i = 0; i < t.length; i += 3) {
        const one = [t[i], t[i + 1], t[i + 2]];
        // a negative length says that no eaves shade the wall from above
        if (whole) { for (const p of one) put(p, f.n, dot(p, e) - u0, p[1] - g, L, cut - g, KIND.plaster); continue; }
        for (const above of [false, true]) {
          const c = slice(one, cut, above);
          for (let k = 1; k + 1 < c.length; k++) for (const p of [c[0], c[k], c[k + 1]]) put(p, f.n, dot(p, e) - u0, p[1] - g, above ? -1 : -L, cut - g, KIND.plaster);
        }
      }
    }
    if (ridge && A > 55 && A < 700) {
      const [e] = axes(ridge.n), w: V3 = [e[2], 0, -e[0]], hx = 0.34, hz = 0.27, y = ridge.p[1] - 0.6, h = 1.75 + 0.5 * hash2(Math.round(r.cx * 7), Math.round(r.cz * 7), 5);
      const at = (u: number, v: number, k: number): V3 => [ridge!.p[0] + e[0] * u + w[0] * v, y + k, ridge!.p[2] + e[2] * u + w[2] * v];
      const quad = (q: V3[], n: V3) => { for (const k of [0, 1, 2, 0, 2, 3]) put(q[k], n, 0, 0, 1, 1, KIND.stone); };
      quad([at(hx, -hz, 0), at(hx, hz, 0), at(hx, hz, h), at(hx, -hz, h)], e); quad([at(-hx, hz, 0), at(-hx, -hz, 0), at(-hx, -hz, h), at(-hx, hz, h)], [-e[0], 0, -e[2]]);
      quad([at(hx, hz, 0), at(-hx, hz, 0), at(-hx, hz, h), at(hx, hz, h)], w); quad([at(-hx, -hz, 0), at(hx, -hz, 0), at(hx, -hz, h), at(-hx, -hz, h)], [-w[0], 0, -w[2]]);
      quad([at(-hx, -hz, h), at(hx, -hz, h), at(hx, hz, h), at(-hx, hz, h)], [0, 1, 0]);
    }
    if (P.length / 3 === start) return;
    spots.sort((p, q) => q.a - p.a);
    for (let k = 0; k < 4; k++) { const s = spots[k % Math.max(1, spots.length)] ?? { x: r.cx, z: r.cz }; tips.push(s.x, s.z); }
    info.push(r.cx, r.cz, g, top, Number.isFinite(eave) ? eave : top, A, start, P.length / 3);
    boxes.push(r.cx, r.cz, r.hl, r.hw, r.a);
    if (floor.length) floors.push(floor); else floors.push(ring.slice(2).flatMap((p, i): V3[] => [[ring[0][0], 0, ring[0][1]], [ring[i + 1][0], 0, ring[i + 1][1]], [p[0], 0, p[1]]]));
  });
  return { position: new Float32Array(P), normal: new Int8Array(N), wall: new Float32Array(W), color: new Uint8Array(C), index: new Uint32Array(I), info: new Float32Array(info), tips: new Float32Array(tips), boxes: new Float32Array(boxes), mask: cover(floors) };
}

function cover(floors: V3[][]): Mask {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const f of floors) for (const p of f) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
  if (!floors.length) return { x: 0, z: 0, w: 0, h: 0, on: new Uint8Array(0) };
  const w = Math.ceil((x1 - x0) / MASK) + 1, h = Math.ceil((z1 - z0) / MASK) + 1, on = new Uint8Array(w * h);
  for (const f of floors) for (let i = 0; i < f.length; i += 3) {
    const [a, b, c] = [f[i], f[i + 1], f[i + 2]].map((p) => [(p[0] - x0) / MASK, (p[2] - z0) / MASK]), A = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(A) < 1e-6) continue;
    for (let z = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); z <= Math.max(a[1], b[1], c[1]); z++) for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.max(a[0], b[0], c[0]); x++) {
      const u = ((b[0] - x) * (c[1] - z) - (b[1] - z) * (c[0] - x)) / A, v = ((c[0] - x) * (a[1] - z) - (c[1] - z) * (a[0] - x)) / A;
      if (u > -0.05 && v > -0.05 && u + v < 1.05) on[z * w + x] = 1;
    }
  }
  return { x: x0, z: z0, w, h, on };
}

function tri3(t: V3[], i: number) {
  const a = t[i], b = t[i + 1], c = t[i + 2], ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

interface Front { e: V3; /** The part that carries the windows, from where to where. */ u0: number; u1: number; y1: number; /** Up to here the wall keeps its width; above is a gable. */ cut: number }
/** Pieces of wall that make one front share its windows. */
function facades(walls: Face[], o: V3): Map<Face, Front> {
  const out = new Map<Face, Front>(), all: { f: Face[]; n: V3; d: number; e: V3; u0: number; u1: number }[] = [];
  for (const f of walls) {
    if (Math.abs(f.n[1]) > 0.3 || !f.tris!.length) continue;
    const [e] = axes(f.n), d = dot(f.tris![0], f.n) - dot(o, f.n), from = dot(o, e); // from the middle of the house, where small differences in direction matter little
    let u0 = Infinity, u1 = -Infinity;
    for (const p of f.tris!) { const u = dot(p, e) - from; u0 = Math.min(u0, u); u1 = Math.max(u1, u); }
    let one = { f: [f], n: f.n, d, e, u0, u1 };
    for (let k = all.length - 1; k >= 0; k--) {
      const q = all[k];
      if (dot(q.n, one.n) < 0.998 || Math.abs(q.d - one.d) > 0.15 || q.u0 > one.u1 + 0.3 || q.u1 < one.u0 - 0.3) continue;
      one = { ...q, f: [...q.f, ...one.f], u0: Math.min(q.u0, one.u0), u1: Math.max(q.u1, one.u1) };
      all.splice(k, 1);
    }
    all.push(one);
  }
  for (const q of all) {
    const t = q.f.flatMap((f) => f.tris!);
    let y0 = Infinity, y1 = -Infinity;
    for (const p of t) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    // from the top down until the wall no longer gets wider: there the gable ends
    let cut = y1, was = across(t, q.e, y1 - 0.12), even = 0;
    for (let y = y1 - 0.37; y > y0 && even < 3; y -= 0.25) {
      const now = across(t, q.e, y);
      if (now[1] - now[0] > was[1] - was[0] + 0.08) { cut = y; even = 0; was = now; } else even++;
    }
    const r: Front = { e: q.e, u0: was[0], u1: was[1], y1, cut };
    for (const f of q.f) out.set(f, r);
  }
  return out;
}

/** From where to where triangles reach at a height. */
function across(t: V3[], e: V3, y: number): [number, number] {
  let a = Infinity, b = -Infinity;
  for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) {
    const p = t[i + k], q = t[i + ((k + 1) % 3)];
    if (p[1] > y === q[1] > y) continue;
    const s = (y - p[1]) / (q[1] - p[1]), u = dot(p, e) * (1 - s) + dot(q, e) * s;
    a = Math.min(a, u); b = Math.max(b, u);
  }
  return a < b ? [a, b] : [0, 0];
}

/** The part of a polygon above or below a height. */
function slice(p: V3[], y: number, above: boolean): V3[] {
  const out: V3[] = [], s = above ? 1 : -1;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], da = (a[1] - y) * s, db = (b[1] - y) * s;
    if (da >= 0) out.push(a);
    if (da > 0 !== db > 0 && da !== 0 && db !== 0) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]); }
  }
  return out;
}
