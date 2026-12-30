/**
 * Where only ten-metre satellite pictures exist, this paints roads, roofs and the edges of
 * woods, fields and beaches from OpenStreetMap over them, so the ground stays readable when
 * flying low. Everything is drawn half transparent: the colours remain those of the photo.
 */
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { VECTOR, fill } from '../world/sources';

export const EXT = 4096, LEVEL = 14;

export interface Shapes {
  wood: Path2D; grass: Path2D; farm: Path2D; sand: Path2D; rock: Path2D; town: Path2D; lake: Path2D; sea: Path2D; streams: Path2D;
  /** Road centre lines by width class. */
  roads: { width: number; casing: string; fill: string; path: Path2D }[];
  roofs: Path2D[];
}

let url: Promise<string> | null = null;
const cache = new Map<string, Promise<Shapes | null>>();

const ROADS: [RegExp, number, string, string][] = [
  [/^(path)$/, 1.6, 'rgba(90,75,50,.25)', 'rgba(205,188,150,.7)'],
  [/^(track)$/, 3.2, 'rgba(90,75,50,.3)', 'rgba(196,176,138,.75)'],
  [/^(service|raceway|busway)$/, 4, 'rgba(40,38,34,.3)', 'rgba(164,160,152,.85)'],
  [/^(minor|tertiary|bridge)$/, 6.4, 'rgba(40,38,34,.35)', 'rgba(150,147,142,.92)'],
  [/^(secondary|primary)$/, 9, 'rgba(235,235,230,.35)', 'rgba(126,124,121,.95)'],
  [/^(trunk|motorway)$/, 15, 'rgba(235,235,230,.45)', 'rgba(116,115,114,.96)'],
];
const ROOFS = ['rgba(196,176,154,.95)', 'rgba(212,206,196,.95)', 'rgba(172,128,102,.95)', 'rgba(150,146,140,.95)'];

function trace(f: VectorTileFeature, p: Path2D, close: boolean) {
  const k = EXT / f.extent;
  for (const r of f.loadGeometry()) {
    r.forEach((q, i) => (i ? p.lineTo(q.x * k, q.y * k) : p.moveTo(q.x * k, q.y * k)));
    if (close) p.closePath();
  }
}

export function shapes(x: number, y: number, z = LEVEL): Promise<Shapes | null> {
  const key = `${z}/${x}/${y}`;
  let s = cache.get(key);
  if (s) return s;
  url ??= fetch(VECTOR.tilejson, { credentials: 'omit' }).then((r) => r.json()).then((j: { tiles: string[] }) => j.tiles[0]);
  s = url.then((u) => fetch(fill(u, z, x, y), { credentials: 'omit' })).then(async (r) => {
    if (!r.ok) return null;
    const vt = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
    const P = () => new Path2D();
    const o: Shapes = { wood: P(), grass: P(), farm: P(), sand: P(), rock: P(), town: P(), lake: P(), sea: P(), streams: P(), roads: ROADS.map(([, width, casing, fl]) => ({ width, casing, fill: fl, path: P() })), roofs: ROOFS.map(P) };
    const each = (name: string, fn: (f: VectorTileFeature, i: number) => void) => { const l = vt.layers[name]; if (l) for (let i = 0; i < l.length; i++) fn(l.feature(i), i); };
    each('landcover', (f) => {
      if (f.type !== 3) return;
      const c = f.properties.class, t = c === 'wood' ? o.wood : c === 'grass' ? o.grass : c === 'farmland' ? o.farm : c === 'sand' ? o.sand : c === 'rock' ? o.rock : null;
      if (t) trace(f, t, true);
    });
    each('landuse', (f) => { if (f.type === 3 && /residential|commercial|retail|industrial/.test(String(f.properties.class))) trace(f, o.town, true); });
    each('water', (f) => { if (f.type === 3) trace(f, f.properties.class === 'ocean' ? o.sea : o.lake, true); });
    each('waterway', (f) => { if (f.type === 2 && !f.properties.intermittent && f.properties.brunnel !== 'tunnel') trace(f, o.streams, false); });
    each('transportation', (f) => {
      if (f.type !== 2 || f.properties.brunnel === 'tunnel') return;
      const c = String(f.properties.class), i = ROADS.findIndex(([re]) => re.test(c));
      if (i >= 0) trace(f, o.roads[i].path, false);
    });
    each('building', (f, i) => { if (f.type === 3) trace(f, o.roofs[(Number(f.id ?? i) * 7 + i) % ROOFS.length], true); });
    return o;
  }).catch(() => { cache.delete(key); return null; });
  cache.set(key, s);
  if (cache.size > 14) cache.delete(cache.keys().next().value!);
  return s;
}

/** Paint the map over a node picture of `px` pixels a side. `metres`: node size on the ground. */
export async function paintMap(g: OffscreenCanvasRenderingContext2D, z: number, x: number, y: number, px: number, metres: number) {
  if (z < LEVEL - 1) return;
  const jobs: { s: Shapes; dx: number; dy: number; size: number; m: number }[] = [];
  if (z < LEVEL) {
    await Promise.all([0, 1, 2, 3].map(async (q) => {
      const s = await shapes(x * 2 + (q & 1), y * 2 + (q >> 1));
      if (s) jobs.push({ s, dx: (q & 1) * px / 2, dy: (q >> 1) * px / 2, size: px / 2, m: metres / 2 });
    }));
  } else {
    const k = 2 ** (z - LEVEL), s = await shapes(Math.floor(x / k), Math.floor(y / k));
    if (s) jobs.push({ s, dx: -(x % k) * px, dy: -(y % k) * px, size: px * k, m: metres * k });
  }
  const mpp = metres / px;
  for (const { s, dx, dy, size, m } of jobs) {
    g.save();
    g.beginPath();
    g.rect(Math.max(0, dx), Math.max(0, dy), Math.min(px, dx + size) - Math.max(0, dx), Math.min(px, dy + size) - Math.max(0, dy));
    g.clip();
    const k = size / EXT, unit = EXT / m; // tile units per metre
    g.setTransform(k, 0, 0, k, dx, dy);
    g.lineJoin = g.lineCap = 'round';
    const area = (p: Path2D, c: string) => { g.fillStyle = c; g.fill(p, 'evenodd'); };
    area(s.farm, 'rgba(168,160,96,.10)');
    area(s.grass, 'rgba(112,138,62,.16)');
    area(s.town, 'rgba(150,142,132,.12)');
    area(s.rock, 'rgba(150,142,130,.16)');
    area(s.sand, 'rgba(232,214,178,.5)');
    area(s.wood, 'rgba(26,48,20,.30)');
    area(s.sea, 'rgba(26,84,96,.26)');
    area(s.lake, 'rgba(24,62,82,.62)'); // clearly blue, which is how the terrain shader recognises water
    g.lineWidth = 0.8 * unit * Math.max(1, mpp);
    g.strokeStyle = 'rgba(20,34,18,.35)'; g.stroke(s.wood);
    g.strokeStyle = 'rgba(70,72,40,.25)'; g.stroke(s.farm);
    g.lineWidth = Math.max(2.5, mpp) * unit; g.strokeStyle = 'rgba(60,92,96,.5)'; g.stroke(s.streams);
    for (const r of s.roads) {
      const w = Math.max(r.width, mpp * 0.7);
      if (r.width < mpp * 0.35) continue; // too thin to matter from here
      g.globalAlpha = Math.min(1, (r.width / (mpp * 0.8)) ** 0.7);
      g.lineWidth = (w + Math.max(1.6, mpp)) * unit; g.strokeStyle = r.casing; g.stroke(r.path);
      g.lineWidth = w * unit; g.strokeStyle = r.fill; g.stroke(r.path);
    }
    g.globalAlpha = 1;
    g.translate(1.6 * unit, -1.8 * unit);
    for (const p of s.roofs) area(p, 'rgba(18,20,26,.42)');
    g.translate(-1.6 * unit, 1.8 * unit);
    s.roofs.forEach((p, i) => area(p, ROOFS[i]));
    g.restore();
  }
}
