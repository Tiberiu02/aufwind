/**
 * A flying site made from any point on Earth: looks for a slope to run down near the point, for
 * the wind and the hour that suit it, and for a flat field in gliding distance to land on.
 */
import { DEG, clamp, lerp } from '../core/math';
import type { FromWorker, ToWorker } from '../workers/protocol';
import { EARTH, mercX, mercY, type LatLon } from '../world/geo';
import { ELEVATION, IMAGERY, VECTOR, fill, type ImageryId } from '../world/sources';
import type { Site } from './sites';

/** A window of real elevation: north-west corner in Mercator metres, ground metres per cell. */
export interface Field {
  h: Float32Array;
  n: number;
  /** Mercator metres per cell, and of the first cell's middle. */
  step: number;
  mx: number;
  my: number;
  cell: number;
}

export type Heights = (z: number, x0: number, y0: number, nx: number, ny: number) => Promise<Float32Array>;

/** Height at a Mercator position, between the cells. */
const at = (f: Field, mx: number, my: number) => {
  const u = clamp((mx - f.mx) / f.step, 0, f.n - 1.001), v = clamp((my - f.my) / f.step, 0, f.n - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * f.n + i;
  return lerp(lerp(f.h[o], f.h[o + 1], a), lerp(f.h[o + f.n], f.h[o + f.n + 1], a), b);
};

const latOf = (my: number) => Math.atan(Math.sinh(2 * Math.PI * (0.5 - my / EARTH))) / DEG;
const lonOf = (mx: number) => (mx / EARTH - 0.5) * 360;

async function load(get: Heights, p: LatLon, z: number, n: number): Promise<Field> {
  const step = EARTH / 2 ** z / 512, x0 = Math.round(mercX(p.lon) / step - n / 2), y0 = Math.round(mercY(p.lat) / step - n / 2);
  return { h: await get(z, x0, y0, n, n), n, step, mx: (x0 + 0.5) * step, my: (y0 + 0.5) * step, cell: step * Math.cos(p.lat * DEG) };
}

export interface Launch extends LatLon { altitude: number; heading: number; slope: number; moved: number }

/** The best slope to run down within a short walk. */
export function findLaunch(f: Field, p: LatLon, reach = 350): Launch | null {
  const k = Math.cos(p.lat * DEG), px = mercX(p.lon), py = mercY(p.lat), e = Math.max(18, f.cell * 1.2) / k, H = (x: number, y: number) => at(f, x, y);
  let best: Launch | null = null, top = 0;
  const ring = Math.max(12, f.cell);
  for (let r = 0; r <= reach; r += ring) {
    const m = r ? Math.max(6, Math.round((2 * Math.PI * r) / ring / 1.5)) : 1;
    for (let i = 0; i < m; i++) {
      const a = (i / m) * 2 * Math.PI, x = px + (Math.sin(a) * r) / k, y = py - (Math.cos(a) * r) / k, h = H(x, y);
      const gx = (H(x + e, y) - H(x - e, y)) / (2 * e * k), gy = (H(x, y + e) - H(x, y - e)) / (2 * e * k), s = Math.hypot(gx, gy);
      if (s < 0.16 || s > 0.85) continue;
      const dx = -gx / s, dy = -gy / s, drop = (d: number) => h - H(x + (dx * d) / k, y + (dy * d) / k);
      const d1 = drop(60), d2 = drop(160), d3 = drop(330), d4 = drop(700);
      // the ground has to fall away in front, faster than a glider sinks
      if (d1 < 9 || d2 < 28 || d3 < 58) continue;
      const score = 40 + Math.min(d3, 220) * 0.35 + Math.min(Math.max(d4, 0), 450) * 0.12 - 90 * Math.abs(s - 0.48) - r * 0.16;
      if (score <= top) continue;
      top = score;
      best = { lat: latOf(y), lon: lonOf(x), altitude: h, heading: (Math.atan2(dx, -dy) / DEG + 360) % 360, slope: Math.atan(s) / DEG, moved: r };
    }
  }
  return best;
}

export interface Landing extends LatLon { altitude: number; distance: number }

/** Flat places a glider reaches from the launch, best first. */
export function findLandings(f: Field, L: Launch, want = 14): Landing[] {
  const k = Math.cos(L.lat * DEG), n = f.n, lx = mercX(L.lon), ly = mercY(L.lat), q = Math.max(1, Math.round(75 / f.cell)), out: (Landing & { score: number; i: number; j: number })[] = [], hd = L.heading * DEG;
  for (let j = q * 2; j < n - q * 2; j += q) for (let i = q * 2; i < n - q * 2; i += q) {
    const o = j * n + i, h = f.h[o], drop = L.altitude - h;
    if (drop < 60) continue;
    const x = f.mx + i * f.step, y = f.my + j * f.step, dx = (x - lx) * k, dy = (y - ly) * k, d = Math.hypot(dx, dy);
    if (d < 350 || d > drop * 6.6 || d > 15000) continue;
    let lo = h, hi = h, same = 0;
    for (let v = -q; v <= q; v++) for (let u = -q; u <= q; u++) { const w = f.h[o + v * n + u]; if (w < lo) lo = w; if (w > hi) hi = w; if (Math.abs(w - h) < 0.02) same++; }
    if (hi - lo > 14 || same > (2 * q + 1) ** 2 * 0.7) continue; // steep, or a lake
    let wide = 0;
    for (const [u, v] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) if (Math.abs(f.h[o + v * q * n + u * q] - h) < 14) wide++;
    // nothing in the way of a straight glide
    let clear = true;
    for (let t = 0.06; t < 0.94 && clear; t += 0.035) if (lerp(L.altitude + 12, h + 30, t) < at(f, lx + (x - lx) * t, ly + (y - ly) * t) + Math.min(40, 400 * t)) clear = false;
    if (!clear) continue;
    const off = Math.abs(Math.atan2(Math.sin(Math.atan2(dx, -dy) - hd), Math.cos(Math.atan2(dx, -dy) - hd)));
    out.push({ lat: latOf(y), lon: lonOf(x), altitude: h, distance: d, i, j, score: Math.min(drop, 1500) + wide * 60 - (hi - lo) * 22 - Math.abs(d - Math.min(4500, drop * 4.5)) * 0.06 - off * 90 });
  }
  out.sort((a, b) => b.score - a.score);
  const pick: typeof out = [];
  for (const c of out) { if (pick.length >= want) break; if (pick.every((o) => Math.hypot(o.i - c.i, o.j - c.j) > q * 2.5)) pick.push(c); }
  return pick;
}

// ------------------------------------------------------------------ what the maps say

let worker: Worker | null = null, nextId = 1;
const waits = new Map<number, { ok(h: Float32Array): void; no(e: Error): void }>();
/** Elevation straight from the public service, decoded in a worker. */
export const heights: Heights = (z, x0, y0, nx, ny) => {
  if (!worker) {
    worker = new Worker(new URL('../workers/terrain.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<FromWorker>) => { const m = e.data, w = waits.get(m.id); waits.delete(m.id); if (m.type === 'grid') w?.ok(m.heights); else if (m.type === 'error') w?.no(new Error(m.message)); };
    worker.postMessage({ type: 'init', imageryUrl: '', imageryMax: 0, paint: false, elevationUrl: ELEVATION.url, elevationMax: 14, cells: 64, relief: 64, lidar: false, grade: [1, 1, 1], photoSun: [0, 1, 0], tint: [1, 1, 1] } satisfies ToWorker);
  }
  const id = nextId++;
  return new Promise((ok, no) => { waits.set(id, { ok, no }); worker!.postMessage({ type: 'grid', id, z, x0, y0, nx, ny } satisfies ToWorker); });
};

const inside = (p: LatLon, [s, w, n, e]: readonly number[]) => p.lat > s && p.lat < n && p.lon > w && p.lon < e;
/** Where the national surveys have pictures; whether they do at a point is only known by asking. */
const SURVEYS: { id: ImageryId; box: readonly number[]; swiss?: boolean; elevation: number }[] = [
  { id: 'swisstopo', box: [45.8, 5.95, 47.82, 10.5], swiss: true, elevation: 16 },
  { id: 'ign', box: [41.3, -5.2, 51.1, 9.6], elevation: 16 },
  { id: 'pnoa', box: [35.9, -9.4, 43.8, 4.4], elevation: 16 },
  { id: 'pnoa', box: [27.5, -18.3, 29.5, -13.3], elevation: 16 },
  { id: 'gsi', box: [24, 122.9, 45.6, 146], elevation: 14 },
  { id: 'usgs', box: [24.4, -125, 49.4, -66.9], elevation: 16 },
  { id: 'usgs', box: [18.8, -160.3, 22.3, -154.7], elevation: 16 },
  { id: 'usgs', box: [51, -170, 71.5, -129], elevation: 16 },
];

/** Is there a picture, and more on it than one flat colour? */
async function pictured(id: ImageryId, p: LatLon): Promise<boolean> {
  const z = Math.min(16, IMAGERY[id].maxZoom), s = EARTH / 2 ** z;
  try {
    const r = await fetch(fill(IMAGERY[id].url, z, Math.floor(mercX(p.lon) / s), Math.floor(mercY(p.lat) / s)), { credentials: 'omit' });
    if (!r.ok) return false;
    const b = await createImageBitmap(await r.blob()), c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(b, 0, 0, 16, 16);
    b.close();
    const d = g.getImageData(0, 0, 16, 16).data;
    let lo = 255, hi = 0, blank = 0;
    for (let i = 0; i < d.length; i += 4) { lo = Math.min(lo, d[i + 1]); hi = Math.max(hi, d[i + 1]); if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) blank++; }
    return hi - lo > 5 && blank < 60;
  } catch { return false; }
}

export async function surveyAt(p: LatLon, q?: LatLon): Promise<{ id: ImageryId; swiss: boolean; elevation: number }> {
  for (const s of SURVEYS) if (inside(p, s.box) && (await pictured(s.id, p)) && (!q || (await pictured(s.id, q)))) return { id: s.id, swiss: !!s.swiss, elevation: s.elevation };
  return { id: 'sentinel', swiss: false, elevation: 12 };
}

export interface Name { name: string; kind: 'peak' | 'place'; cls: string; lat: number; lon: number; ele: number; rank: number }

let tiles: Promise<string> | null = null;
const named = new Map<string, Promise<Name[]>>();
/** Peaks and places in one tile of the vector map. */
export function names(z: number, x: number, y: number): Promise<Name[]> {
  const key = `${z}/${x}/${y}`;
  let r = named.get(key);
  if (r) return r;
  tiles ??= fetch(VECTOR.tilejson, { credentials: 'omit' }).then((a) => a.json()).then((j: { tiles: string[] }) => j.tiles[0]);
  tiles.catch(() => { tiles = null; });
  r = (async () => {
    const [{ VectorTile }, { PbfReader }, u] = await Promise.all([import('@mapbox/vector-tile'), import('pbf'), tiles!]);
    const a = await fetch(fill(u, z, x, y), { credentials: 'omit' });
    if (!a.ok) return [];
    const vt = new VectorTile(new PbfReader(new Uint8Array(await a.arrayBuffer()))), out: Name[] = [], s = EARTH / 2 ** z;
    for (const kind of ['peak', 'place'] as const) {
      const l = vt.layers[kind === 'peak' ? 'mountain_peak' : 'place'];
      if (l) for (let i = 0; i < l.length; i++) {
        const f = l.feature(i), q = f.properties, g = f.loadGeometry()[0]?.[0], local = String(q.name ?? '');
        const name = /^[\u0000-\u024f’‘'\s-]+$/.test(local) && local ? local : String(q['name:latin'] ?? q.name_en ?? local);
        if (!name || !g || g.x < 0 || g.y < 0 || g.x >= l.extent || g.y >= l.extent) continue;
        if (kind === 'peak' && q.class !== 'peak' && q.class !== 'volcano') continue;
        out.push({ name, kind, cls: String(q.class ?? ''), lat: latOf((y + g.y / l.extent) * s), lon: lonOf((x + g.x / l.extent) * s), ele: Number(q.ele ?? 0), rank: Number(q.rank ?? 99) });
      }
    }
    return out;
  })();
  r.catch(() => named.delete(key));
  named.set(key, r);
  if (named.size > 220) named.delete(named.keys().next().value!);
  return r;
}

async function namesAround(p: LatLon, z = 12): Promise<Name[]> {
  const s = EARTH / 2 ** z, tx = mercX(p.lon) / s, ty = mercY(p.lat) / s, x = Math.floor(tx - 0.5), y = Math.floor(ty - 0.5);
  const all = await Promise.all([0, 1, 2, 3].map((k) => names(z, x + (k & 1), y + (k >> 1)).catch(() => [] as Name[])));
  return all.flat();
}

export const metres = (a: LatLon, b: LatLon) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos(((a.lat + b.lat) / 2) * DEG));
const closest = (p: LatLon, l: Name[]) => l.map((n) => ({ n, d: metres(p, n) })).sort((a, b) => a.d - b.d)[0];

/** Fields that are not woods, lakes, or full of houses. */
async function land(p: LatLon): Promise<boolean> {
  try {
    const { shapes, EXT, LEVEL } = await import('../workers/mapPaint');
    const s = EARTH / 2 ** LEVEL, tx = mercX(p.lon) / s, ty = mercY(p.lat) / s, m = await shapes(Math.floor(tx), Math.floor(ty));
    if (!m) return true;
    const g = document.createElement('canvas').getContext('2d')!, u = EXT / (s * Math.cos(p.lat * DEG));
    for (const [dx, dy] of [[0, 0], [45, 0], [-45, 0], [0, 45], [0, -45]]) {
      const x = (tx % 1) * EXT + dx * u, y = (ty % 1) * EXT + dy * u;
      if ([m.wood, m.lake, m.sea, ...m.roofs].some((q) => g.isPointInPath(q, x, y, 'evenodd'))) return false;
    }
    return !g.isPointInPath(m.town, (tx % 1) * EXT, (ty % 1) * EXT, 'evenodd');
  } catch { return true; }
}

// ------------------------------------------------------------------ the site

export const siteKey = (p: LatLon) => `at:${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

/** Everything but the names and pictures. */
export function siteFrom(L: Launch, T: Landing, survey: { id: ImageryId; swiss: boolean; elevation: number }, near: Name[]): Site {
  const south = L.lat < 0, abs = Math.abs(L.lat), drop = L.altitude - T.altitude, peaks = near.filter((n) => n.kind === 'peak').sort((a, b) => b.ele - a.ele);
  const top = closest(L, peaks), town = closest(T, near.filter((n) => n.kind === 'place')), here = closest(L, near.filter((n) => n.kind === 'place'));
  const name = top && top.d < 1600 ? top.n.name : here && here.d < 2500 ? here.n.name : `${abs.toFixed(3)}° ${south ? 'S' : 'N'}, ${Math.abs(L.lon).toFixed(3)}° ${L.lon < 0 ? 'W' : 'E'}`;
  // the sun has to stand in front of the slope: in the east in the morning, in the west in the afternoon
  const side = south ? -((((L.heading + 180) % 360) + 360) % 360 - 180) : L.heading - 180, time = Math.abs(side) > 125 ? 13 : clamp(12.7 + side / 30, 10, 16.5);
  const high = abs > 35 ? 1 : 0, alpine = abs > 41 && L.altitude > 1100;
  return {
    id: siteKey(L), name, place: town && town.d < 9000 ? town.n.name : '', country: '', cc: '', swiss: survey.swiss, own: true,
    imagery: survey.id, elevationMax: survey.elevation,
    launch: { name, lat: L.lat, lon: L.lon, heading: Math.round(L.heading), altitude: Math.round(L.altitude) },
    landing: { name: town && town.d < 4000 ? town.n.name : 'Valley field', lat: T.lat, lon: T.lon, altitude: Math.round(T.altitude) },
    level: drop > 1600 || L.slope > 36 ? 3 : drop > 900 || T.distance > drop * 5 ? 2 : 1,
    kind: 'Big glide',
    blurb: `Your own launch, ${Math.round(L.slope)}° steep. The game looked for this slope and for a field to land on in the real elevation data; nobody has checked whether one may fly here.`,
    tip: `The field is ${(T.distance / 1000).toFixed(1)} km away and ${Math.round(drop)} m lower, a glide of ${(T.distance / drop).toFixed(1)} to one.`,
    conditions: { windDir: (Math.round(L.heading / 10) * 10) % 360, windSpeed: 8, thermals: drop > 350 ? 0.65 : 0.3, base: Math.round(Math.min(4800, L.altitude + (alpine ? 1000 : 800)) / 50) * 50, time: Math.round(time * 4) / 4, day: abs > 23 ? (south ? 15 : 196) : 80 },
    look: Math.round(L.heading), haze: L.altitude > 1500 ? 5 : 7,
    flora: abs < 23.5 ? (L.altitude > 2600 ? 'pine' : 'tropical') : abs < 43 && !alpine ? 'pine' : alpine ? 'alpine' : 'mixed',
    larch: 0.2, cows: survey.swiss,
    snow: high ? [Math.max(0, 650 + (46.7 - abs) * 130), Math.max(900, 3300 + (46.7 - abs) * 130)] : undefined,
    peaks: peaks.slice(0, 8).map((n) => ({ name: n.name, lat: n.lat, lon: n.lon, ele: n.ele })),
  };
}

export type Scout = { ok: true; site: Site; launch: Launch; landing: Landing } | { ok: false; why: string };

/** Looks at the country around a point and makes a site of it, or says why not. */
export async function scout(p: LatLon, exact = false, get: Heights = heights): Promise<Scout> {
  const wide = await load(get, p, 12, 900);
  let fine: Field | null = null;
  try {
    fine = await load(get, p, 14, 300);
    // where nothing finer exists the window comes back empty
    if (Math.abs(at(fine, mercX(p.lon), mercY(p.lat)) - at(wide, mercX(p.lon), mercY(p.lat))) > 60) fine = null;
  } catch { /* the coarse one will do */ }
  // a shared launch is taken as it is, if it can be flown
  const L = (exact ? findLaunch(fine ?? wide, p, 8) : null) ?? findLaunch(fine ?? wide, p) ?? (fine ? findLaunch(wide, p) : null);
  if (!L) return { ok: false, why: 'No slope to take off from here. It has to fall away for a few hundred metres; try the side of a hill.' };
  const fields = findLandings(wide, L);
  if (!fields.length) return { ok: false, why: 'A slope, but no field in gliding distance to land on. Try higher up, or another side of the mountain.' };
  const good = await Promise.all(fields.map(land)), i = good.indexOf(true);
  const T = fields[i < 0 ? 0 : i];
  const [survey, a, b] = await Promise.all([surveyAt(L, T), namesAround(L), namesAround(T)]);
  const seen = new Set<string>(), near = [...a, ...b].filter((n) => { const k = `${n.name}${n.lat.toFixed(3)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { ok: true, site: siteFrom(L, T, survey, near), launch: L, landing: T };
}
