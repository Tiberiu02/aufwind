/// <reference lib="webworker" />
/**
 * Reads OpenStreetMap vector tiles and turns them into what the scenery needs: houses as
 * oriented boxes, a land-cover grid, cableway lines, and named peaks and places.
 */
import { download } from '../core/net';
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { fill } from '../world/sources';
import { COVER, COVER_N } from './cover';
import { plan, raise, type Plan, type Pt, type Row } from './houses';
import { noRoads, readRoads, readStreams, type Block, type RoadSet, type StreamSet } from './roads';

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
  /** Strips for take-off and landing, local metres and half the width: no house stands in the way there. */
  free: { ax: number; az: number; bx: number; bz: number; r: number }[];
}

/** Second step: walls and roofs, once the ground under the houses is known. */
export interface RaiseRequest {
  raise: true;
  id: number;
  key: string;
  ground: Float32Array;
  roofs: Uint8Array;
  alpine: boolean;
}
export interface RaiseReply extends Row {
  id: number;
}
/** The tile is gone. */
export interface ForgetRequest {
  forget: string;
}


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
  /** cx, cz, half length, half width, angle, height per wing, for collisions. */
  houses: Float32Array;
  /** Outlines of the houses, x, z in metres from the tile corner; the first point of each, plus the total. */
  outline: Float32Array;
  outlineAt: Uint32Array;
  /** Per house: its number, its colour on the map or -1, floor area. */
  look: Float64Array;
  cover: Uint8Array;
  /** Cableways: kind and local x, z pairs. */
  lines: { kind: string; pts: number[] }[];
  roads: RoadSet;
  streams: StreamSet;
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

const parseColor = (c: unknown) => {
  if (typeof c !== 'string') return -1;
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  return m ? parseInt(m[1], 16) : -1;
};

const plans = new Map<string, Plan[]>();

ctx.onmessage = async (e: MessageEvent<VectorRequest | RaiseRequest | ForgetRequest>) => {
  const m = e.data;
  if ('forget' in m) { plans.delete(m.forget); return; }
  if ('raise' in m) {
    const r: RaiseReply = { id: m.id, ...raise(plans.get(m.key) ?? [], m.ground, m.roofs, m.alpine) };
    ctx.postMessage(r, [r.position.buffer, r.normal.buffer, r.wall.buffer, r.color.buffer, r.index.buffer, r.from.buffer]);
    return;
  }
  const out: VectorReply = { id: m.id, ok: false, houses: new Float32Array(0), outline: new Float32Array(0), outlineAt: new Uint32Array(1), look: new Float64Array(0), cover: new Uint8Array(COVER_N * COVER_N), lines: [], roads: noRoads(), streams: { at: new Uint32Array(1), pts: new Float32Array(0), big: new Uint8Array(0) }, labels: [] };
  try {
    const b = await download(fill(m.url, m.z, m.x, m.y), (r) => r.arrayBuffer());
    out.ok = true;
    if (b) read(new VectorTile(new PbfReader(new Uint8Array(b))), m, out);
  } catch { /* reported through ok = false */ }
  ctx.postMessage(out, [out.houses.buffer, out.outline.buffer, out.outlineAt.buffer, out.look.buffer, out.cover.buffer, out.roads.info.buffer, out.roads.at.buffer, out.roads.pts.buffer, out.roads.parked.buffer, out.streams.at.buffer, out.streams.pts.buffer, out.streams.big.buffer]);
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

  const houses: number[] = [], outline: number[] = [], at: number[] = [0], list: Plan[] = [];
  each('building', (f, ext) => {
    if (f.type !== 3 || f.properties.hide_3d) return;
    const h = Number(f.properties.render_height ?? 5), h0 = Number(f.properties.render_min_height ?? 0);
    if (h0 > 0.5) return;
    const col = parseColor(f.properties.colour), k = S / ext;
    for (const ring of f.loadGeometry()) {
      if (ringArea(ring) <= 0) continue; // holes
      let cx = 0, cy = 0;
      for (const p of ring) { cx += p.x / ring.length; cy += p.y / ring.length; }
      if (cx < 0 || cy < 0 || cx >= ext || cy >= ext) continue; // belongs to the neighbour
      const b = plan(ring.map((p): Pt => [p.x * k, p.y * k]), h, Math.abs(h - 5) > 0.01, col, Math.round(m.ox + cx * k) * 31 + Math.round(m.oz + cy * k));
      if (!b) continue;
      if (m.free.some((c) => b.ring.some(([x, z]) => { const dx = c.bx - c.ax, dz = c.bz - c.az, u = m.ox + x - c.ax, v = m.oz + z - c.az, t = Math.min(1, Math.max(0, (u * dx + v * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(u - dx * t, v - dz * t) < c.r - 6; }))) continue;
      list.push(b);
      for (const x of b.boxes) houses.push(m.ox + x.cx, m.oz + x.cz, x.hl, x.hw, x.a, b.top);
      for (const [x, z] of b.ring) outline.push(x, z);
      at.push(outline.length / 2);
    }
  });
  plans.set(`${m.x}/${m.y}`, list);
  out.houses = new Float32Array(houses);
  out.outline = new Float32Array(outline);
  out.outlineAt = new Uint32Array(at);
  out.look = new Float64Array(list.flatMap((b) => [b.seed, b.colour, b.area]));
  const blocks: Block[] = [];
  for (let i = 0; i < houses.length; i += 6) blocks.push({ cx: houses[i], cz: houses[i + 1], hl: houses[i + 2], hw: houses[i + 3], a: houses[i + 4] });
  out.roads = readRoads(vt, m.ox, m.oz, S, blocks);
  out.streams = readStreams(vt, m.ox, m.oz, S);

  each('transportation', (f, ext) => {
    if (f.properties.class !== 'aerialway' || f.type !== 2) return;
    const kind = String(f.properties.subclass ?? '');
    if (!/gondola|cable_car|chair_lift|mixed_lift/.test(kind)) return;
    for (const l of f.loadGeometry()) out.lines.push({ kind, pts: l.flatMap((p) => [m.ox + (p.x / ext) * S, m.oz + (p.y / ext) * S]) });
  });
}
