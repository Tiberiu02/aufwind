/// <reference lib="webworker" />
/**
 * Reads OpenStreetMap vector tiles and turns them into what the scenery needs: houses as
 * oriented boxes, a land-cover grid, cableway lines, and named peaks and places.
 */
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { fill } from '../world/sources';

export interface VectorRequest {
  id: number;
  url: string;
  z: number;
  x: number;
  y: number;
  /** Local metres of the tile's north-west corner and its size. */
  ox: number;
  oz: number;
  size: number;
  /** Names and peaks only, for distant labels. */
  labelsOnly: boolean;
}

export const COVER = { none: 0, wood: 1, grass: 2, rock: 3, ice: 4, water: 5, sand: 6, farmland: 7 } as const;
export const COVER_N = 128;

export interface Label {
  name: string;
  x: number;
  z: number;
  ele: number;
  rank: number;
  kind: 'peak' | 'place' | 'pass';
  cls: string;
}

export interface VectorReply {
  id: number;
  ok: boolean;
  /** cx, cz, half length, half width, angle, height per house. */
  houses: Float32Array;
  /** 0xRRGGBB or -1. */
  houseColor: Int32Array;
  cover: Uint8Array;
  /** Cableways: kind and local x, z pairs. */
  lines: { kind: string; pts: number[] }[];
  labels: Label[];
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function ringArea(r: { x: number; y: number }[]) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j].x - r[i].x) * (r[i].y + r[j].y);
  return a / 2;
}

/** Even-odd scanline fill of a feature's rings into the cover grid. */
function paint(f: VectorTileFeature, ext: number, grid: Uint8Array, v: number) {
  const N = COVER_N, rings = f.loadGeometry(), k = N / ext;
  let y0 = N, y1 = 0;
  for (const r of rings) for (const p of r) { y0 = Math.min(y0, p.y * k); y1 = Math.max(y1, p.y * k); }
  const xs: number[] = [];
  for (let j = Math.max(0, Math.floor(y0)); j < Math.min(N, Math.ceil(y1)); j++) {
    const y = j + 0.5;
    xs.length = 0;
    for (const r of rings) for (let i = 0, q = r.length - 1; i < r.length; q = i++) {
      const ay = r[q].y * k, by = r[i].y * k;
      if (ay <= y === by <= y) continue;
      xs.push((r[q].x + ((y - ay) / (by - ay)) * (r[i].x - r[q].x)) * k);
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil(xs[i] - 0.5)); c < Math.min(N, xs[i + 1] - 0.5); c++) grid[j * N + c] = v;
  }
}

/** Smallest rectangle around a footprint, tried along each of its edges. */
function fit(r: { x: number; y: number }[]): [number, number, number, number, number] | null {
  let best: [number, number, number, number, number] | null = null, bestA = Infinity;
  for (let i = 0; i + 1 < r.length; i++) {
    const dx = r[i + 1].x - r[i].x, dy = r[i + 1].y - r[i].y, l = Math.hypot(dx, dy);
    if (l < 3) continue;
    const c = dx / l, s = dy / l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of r) {
      const u = p.x * c + p.y * s, v = -p.x * s + p.y * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const a = (u1 - u0) * (v1 - v0);
    if (a < bestA) {
      bestA = a;
      const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
      best = [u * c - v * s, u * s + v * c, (u1 - u0) / 2, (v1 - v0) / 2, Math.atan2(s, c)];
    }
  }
  return best;
}

const parseColor = (c: unknown) => {
  if (typeof c !== 'string') return -1;
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  return m ? parseInt(m[1], 16) : -1;
};

ctx.onmessage = async (e: MessageEvent<VectorRequest>) => {
  const m = e.data;
  const out: VectorReply = { id: m.id, ok: false, houses: new Float32Array(0), houseColor: new Int32Array(0), cover: new Uint8Array(COVER_N * COVER_N), lines: [], labels: [] };
  try {
    const r = await fetch(fill(m.url, m.z, m.x, m.y), { credentials: 'omit' });
    if (r.ok) {
      const vt = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
      out.ok = true;
      read(vt, m, out);
    } else out.ok = r.status === 404 || r.status === 204;
  } catch { /* reported through ok = false */ }
  ctx.postMessage(out, [out.houses.buffer, out.houseColor.buffer, out.cover.buffer]);
};

function read(vt: VectorTile, m: VectorRequest, out: VectorReply) {
  const each = (name: string, f: (x: VectorTileFeature, ext: number) => void) => {
    const l = vt.layers[name];
    if (l) for (let i = 0; i < l.length; i++) f(l.feature(i), l.extent);
  };
  const S = m.size;
  const label = (kind: Label['kind']) => (f: VectorTileFeature, ext: number) => {
    const p = f.properties, g = f.loadGeometry()[0]?.[0];
    const name = (p['name:latin'] ?? p.name_en ?? p.name) as string | undefined;
    if (!name || !g || g.x < 0 || g.y < 0 || g.x >= ext || g.y >= ext) return;
    if (kind === 'peak' && p.class !== 'peak' && p.class !== 'volcano') return;
    out.labels.push({ name: String(p.name && /^[\u0000-\u024f’‘'\s-]+$/.test(String(p.name)) ? p.name : name), x: m.ox + (g.x / ext) * S, z: m.oz + (g.y / ext) * S, ele: Number(p.ele ?? 0), rank: Number(p.rank ?? 99), kind, cls: String(p.class ?? '') });
  };
  each('mountain_peak', label('peak'));
  each('place', label('place'));
  if (m.labelsOnly) return;

  const wood: (() => void)[] = [];
  each('landcover', (f, ext) => {
    const c = f.properties.class as string;
    const v = c === 'wood' ? COVER.wood : c === 'grass' ? COVER.grass : c === 'rock' ? COVER.rock : c === 'ice' ? COVER.ice : c === 'sand' ? COVER.sand : c === 'farmland' ? COVER.farmland : 0;
    if (!v || f.type !== 3) return;
    const paintIt = () => paint(f, ext, out.cover, v);
    if (v === COVER.wood) wood.push(paintIt); else paintIt();
  });
  for (const w of wood) w();
  each('water', (f, ext) => { if (f.type === 3 && f.properties.class !== 'swimming_pool') paint(f, ext, out.cover, COVER.water); });

  const houses: number[] = [], colors: number[] = [];
  each('building', (f, ext) => {
    if (f.type !== 3 || f.properties.hide_3d) return;
    const h = Number(f.properties.render_height ?? 5), h0 = Number(f.properties.render_min_height ?? 0);
    if (h0 > 0.5) return;
    const col = parseColor(f.properties.colour), k = S / ext;
    for (const ring of f.loadGeometry()) {
      if (ringArea(ring) <= 0) continue; // holes
      const b = fit(ring);
      if (!b) continue;
      const [cx, cy] = b;
      if (cx < 0 || cy < 0 || cx >= ext || cy >= ext) continue; // belongs to the neighbour
      let hl = b[2] * k, hw = b[3] * k, a = b[4];
      if (hl * hw < 3) continue;
      if (hw > hl) { [hl, hw] = [hw, hl]; a += Math.PI / 2; }
      const full = Math.sqrt(Math.min(1, Math.max(0.45, Math.abs(ringArea(ring)) / (4 * b[2] * b[3])))); // angular shapes shrink a little
      houses.push(m.ox + cx * k, m.oz + cy * k, hl * full, hw * full, a, h);
      colors.push(col);
    }
  });
  out.houses = new Float32Array(houses);
  out.houseColor = new Int32Array(colors);

  each('transportation', (f, ext) => {
    if (f.properties.class !== 'aerialway' || f.type !== 2) return;
    const kind = String(f.properties.subclass ?? '');
    if (!/gondola|cable_car|chair_lift|mixed_lift/.test(kind)) return;
    for (const l of f.loadGeometry()) out.lines.push({ kind, pts: l.flatMap((p) => [m.ox + (p.x / ext) * S, m.oz + (p.y / ext) * S]) });
  });
}
