/** Roads and railways of a map tile as lines to drive along, and sensible places for parked cars. */
import type { VectorTile, VectorTileFeature } from '@mapbox/vector-tile';
import { rng } from '../core/math';

/** Order of the kinds; rails come last. */
export const WAYS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'rail'] as const;
export const HALF_WIDTH = [7, 4.2, 3.6, 3.4, 3.0, 2.2, 1.7, 1.5];
export const enum Way { Tunnel = 1, Bridge = 2, OneWay = 4 }

export interface RoadSet {
  /** Kind and flags, two numbers a line. */
  info: Uint8Array;
  /** First point of every line, plus the total. */
  at: Uint32Array;
  /** Local x, z. */
  pts: Float32Array;
  /** x, z, angle of parked cars. */
  parked: Float32Array;
}
export interface Block { cx: number; cz: number; hl: number; hw: number; a: number }

export interface StreamSet { at: Uint32Array; pts: Float32Array; big: Uint8Array }
/** Rivers and streams as lines in local metres. */
export function readStreams(vt: VectorTile, ox: number, oz: number, S: number): StreamSet {
  const at = [0], pts: number[] = [], big: number[] = [], layer = vt.layers.waterway;
  if (layer) for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), c = String(f.properties.class ?? '');
    if (f.type !== 2 || !/river|stream/.test(c) || f.properties.brunnel === 'tunnel') continue;
    for (const line of f.loadGeometry()) for (const l of clip(line, f.extent)) {
      for (const p of l) pts.push(ox + (p.x / f.extent) * S, oz + (p.y / f.extent) * S);
      at.push(pts.length / 2);
      big.push(c === 'river' ? 1 : 0);
    }
  }
  return { at: new Uint32Array(at), pts: new Float32Array(pts), big: new Uint8Array(big) };
}

export const noRoads = (): RoadSet => ({ info: new Uint8Array(0), at: new Uint32Array(1), pts: new Float32Array(0), parked: new Float32Array(0) });

const kindOf = (f: VectorTileFeature) => {
  const c = String(f.properties.class ?? '').replace('_construction', '');
  if (c === 'rail' || c === 'transit') return /subway|monorail/.test(String(f.properties.subclass ?? '')) ? -1 : 7;
  if (f.properties.service && c === 'service') return 6;
  return (WAYS as readonly string[]).indexOf(c);
};

/** Cut a line at the borders of the tile, so that neighbours meet exactly. */
function clip(l: { x: number; y: number }[], E: number): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i], b = l[i + 1], dx = b.x - a.x, dy = b.y - a.y;
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, a.x], [dx, E - a.x], [-dy, a.y], [dy, E - a.y]]) {
      if (p === 0) { if (q < 0) ok = false; } else { const r = q / p; if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r); }
    }
    if (!ok || t0 >= t1) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    if (t0 > 0 || !cur.length) { if (cur.length > 1) out.push(cur); cur = [{ x: a.x + dx * t0, y: a.y + dy * t0 }]; }
    cur.push({ x: a.x + dx * t1, y: a.y + dy * t1 });
    if (t1 < 1) { out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

export function readRoads(vt: VectorTile, ox: number, oz: number, S: number, blocks: Block[]): RoadSet {
  const info: number[] = [], at = [0], pts: number[] = [], layer = vt.layers.transportation;
  if (layer) for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), k = kindOf(f);
    if (k < 0 || f.type !== 2) continue;
    const b = f.properties.brunnel, flags = (b === 'tunnel' ? Way.Tunnel : b === 'bridge' ? Way.Bridge : 0) | (f.properties.oneway === 1 ? Way.OneWay : 0);
    for (const line of f.loadGeometry()) for (const l of clip(line, f.extent)) {
      info.push(k, flags);
      for (const p of l) pts.push(ox + (p.x / f.extent) * S, oz + (p.y / f.extent) * S);
      at.push(pts.length / 2);
    }
  }
  const set: RoadSet = { info: new Uint8Array(info), at: new Uint32Array(at), pts: new Float32Array(pts), parked: new Float32Array(0) };
  set.parked = new Float32Array(park(set, vt, ox, oz, S, blocks));
  return set;
}

const CELL = 24;
function park(s: RoadSet, vt: VectorTile, ox: number, oz: number, S: number, blocks: Block[]): number[] {
  const R = rng((Math.round(ox) * 7919 + Math.round(oz) * 104729) >>> 0), W = Math.ceil(S / CELL), out: number[] = [];
  const segs = new Map<number, number[]>(), hs = new Map<number, Block[]>(), cell = (x: number, z: number) => Math.floor((z - oz) / CELL) * (W + 8) + Math.floor((x - ox) / CELL);
  for (let l = 0; l + 1 < s.at.length; l++) {
    if (s.info[l * 2] > 6 || s.info[l * 2 + 1] & 3) continue;
    for (let p = s.at[l]; p + 1 < s.at[l + 1]; p++) {
      const ax = s.pts[p * 2], az = s.pts[p * 2 + 1], bx = s.pts[p * 2 + 2], bz = s.pts[p * 2 + 3], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL * 0.6)));
      let last = -1;
      for (let i = 0; i <= n; i++) { const c = cell(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n); if (c === last) continue; last = c; let q = segs.get(c); if (!q) segs.set(c, (q = [])); q.push(p, s.info[l * 2]); }
    }
  }
  for (const b of blocks) { const c = cell(b.cx, b.cz); let q = hs.get(c); if (!q) hs.set(c, (q = [])); q.push(b); }
  const road = (x: number, z: number, max: number) => {
    let d = max, best: { x: number; z: number; ux: number; uz: number; k: number; d: number } | null = null;
    const r = Math.ceil(max / CELL), i = Math.floor((x - ox) / CELL), j = Math.floor((z - oz) / CELL);
    for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) {
      const q = segs.get((j + v) * (W + 8) + i + u);
      if (q) for (let e = 0; e < q.length; e += 2) {
        const p = q[e] * 2, ax = s.pts[p], az = s.pts[p + 1], dx = s.pts[p + 2] - ax, dz = s.pts[p + 3] - az, L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)), px = ax + dx * t, pz = az + dz * t, dd = Math.hypot(px - x, pz - z);
        if (dd < d) { const L = Math.sqrt(L2); d = dd; best = { x: px, z: pz, ux: dx / L, uz: dz / L, k: q[e + 1], d: dd }; }
      }
    }
    return best;
  };
  /** Is this spot free of houses? */
  const free = (x: number, z: number, m: number) => {
    const i = Math.floor((x - ox) / CELL), j = Math.floor((z - oz) / CELL);
    for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) for (const b of hs.get((j + v) * (W + 8) + i + u) ?? []) {
      const c = Math.cos(b.a), n = Math.sin(b.a), dx = x - b.cx, dz = z - b.cz;
      if (Math.abs(dx * c + dz * n) < b.hl + m && Math.abs(-dx * n + dz * c) < b.hw + m) return false;
    }
    return true;
  };
  const taken = new Set<string>();
  const put = (x: number, z: number, a: number, gap: number) => {
    if (out.length > 4800 || x < ox || z < oz || x > ox + S || z > oz + S || !free(x, z, 1.4)) return;
    const near = road(x, z, 12);
    if (near && near.d < HALF_WIDTH[near.k] + gap) return;
    const key = `${Math.round(x / 2.4)},${Math.round(z / 2.4)}`;
    if (taken.has(key)) return;
    taken.add(key);
    out.push(x, z, a);
  };
  // by the house, on the side of the road
  for (const b of blocks) {
    if (b.hl * b.hw < 14 || R() > 0.62) continue;
    const q = road(b.cx, b.cz, 46);
    if (!q || q.d < 4) continue;
    const dx = (q.x - b.cx) / q.d, dz = (q.z - b.cz) / q.d, c = Math.cos(b.a), n = Math.sin(b.a), reach = Math.min(b.hl / Math.max(0.05, Math.abs(dx * c + dz * n)), b.hw / Math.max(0.05, Math.abs(-dx * n + dz * c))), side = (R() - 0.5) * b.hl * 1.2;
    if (q.d - reach < 6.2) put(q.x - dx * (HALF_WIDTH[q.k] + 1.2) - dz * side, q.z - dz * (HALF_WIDTH[q.k] + 1.2) + dx * side, Math.atan2(q.ux, -q.uz), 0.2);
    else for (let i = 0, m = R() < 0.3 ? 2 : 1; i < m; i++) put(b.cx + dx * (reach + 3.0) - dz * (side + i * 2.7), b.cz + dz * (reach + 3.0) + dx * (side + i * 2.7), Math.atan2(dx, -dz) + (R() < 0.5 ? Math.PI : 0), 1.2);
  }
  // along the kerb where people live
  for (let l = 0; l + 1 < s.at.length; l++) {
    const k = s.info[l * 2];
    if (k < 4 || k > 5 || s.info[l * 2 + 1] & 3) continue;
    for (let p = s.at[l]; p + 1 < s.at[l + 1]; p++) {
      const ax = s.pts[p * 2], az = s.pts[p * 2 + 1], dx = s.pts[p * 2 + 2] - ax, dz = s.pts[p * 2 + 3] - az, L = Math.hypot(dx, dz);
      for (let d = 4; d < L - 4; d += 6.4) {
        if (R() > 0.16) continue;
        const x = ax + (dx * d) / L, z = az + (dz * d) / L, sd = R() < 0.5 ? 1 : -1, o = HALF_WIDTH[k] + 1.15;
        let homes = 0;
        const i = Math.floor((x - ox) / CELL), j = Math.floor((z - oz) / CELL);
        for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) homes += hs.get((j + v) * (W + 8) + i + u)?.length ?? 0;
        if (homes > 2) put(x + (-dz / L) * o * sd, z + (dx / L) * o * sd, Math.atan2(dx, -dz) + (sd > 0 ? 0 : Math.PI), 0.15);
      }
    }
  }
  // car parks
  const poi = vt.layers.poi;
  if (poi) for (let i = 0; i < poi.length; i++) {
    const f = poi.feature(i), g = f.loadGeometry()[0]?.[0];
    if (f.properties.subclass !== 'parking' || !g || g.x < 0 || g.y < 0 || g.x >= f.extent || g.y >= f.extent) continue;
    const x = ox + (g.x / f.extent) * S, z = oz + (g.y / f.extent) * S, q = road(x, z, 90), ux = q?.ux ?? 1, uz = q?.uz ?? 0, full = 0.5 + 0.4 * R();
    for (const row of [-18.6, -12.6, -2.6, 2.6, 12.6, 18.6]) for (let c = -7; c <= 7; c++) if (R() < full - Math.abs(row) * 0.006) put(x + ux * c * 2.75 - uz * row, z + uz * c * 2.75 + ux * row, Math.atan2(-uz, -ux) + (R() < 0.6 ? 0 : Math.PI), 1.6);
  }
  return out;
}
