/// <reference lib="webworker" />
/**
 * Draws topographic map tiles for places whose survey publishes none: contour lines and shading
 * from the elevation tiles; woods, water, roads and houses from OpenStreetMap.
 */
import { blobOf, download } from '../core/net';
import { ELEVATION, fill } from '../world/sources';
import { EXT, LEVEL, shapes } from './mapPaint';

export interface MapJob { key: string; z: number; x: number; y: number }
export interface MapReply { key: string; image: ImageBitmap | null }

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const PX = 512, DEM = 512, DEEP = 12;
const seen = new Map<string, Promise<Float32Array | null>>();
let pad: OffscreenCanvasRenderingContext2D | null = null;

function dem(z: number, x: number, y: number): Promise<Float32Array | null> {
  const n = 2 ** z, key = `${z}/${x}/${y}`;
  if (y < 0 || y >= n) return Promise.resolve(null);
  let p = seen.get(key);
  if (p) { seen.delete(key); seen.set(key, p); return p; }
  p = (async () => {
    const f = await download(fill(ELEVATION.url, z, ((x % n) + n) % n, y), blobOf);
    if (!f) return null;
    const b = await createImageBitmap(f, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    pad ??= new OffscreenCanvas(DEM, DEM).getContext('2d', { willReadFrequently: true })!;
    pad.globalCompositeOperation = 'copy';
    pad.drawImage(b, 0, 0, DEM, DEM);
    const d = pad.getImageData(0, 0, DEM, DEM).data;
    b.close();
    const h = new Float32Array(DEM * DEM);
    for (let i = 0, j = 0; i < h.length; i++, j += 4) h[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
    return h;
  })().catch(() => { seen.delete(key); return null; });
  seen.set(key, p);
  if (seen.size > 8) seen.delete(seen.keys().next().value!);
  return p;
}

/** Heights over a map tile, with one more row on every side. */
async function relief(z: number, x: number, y: number) {
  const ez = Math.max(0, Math.min(DEEP, z - 2)), k = 2 ** (z - ez), n = DEM / k, x0 = x * n - 1, y0 = y * n - 1, N = n + 2, out = new Float32Array(N * N);
  const tiles = new Map<string, Float32Array | null>(), T = (v: number) => Math.floor(v / DEM);
  for (const ty of new Set([T(y0), T(y0 + N - 1)])) for (const tx of new Set([T(x0), T(x0 + N - 1)])) tiles.set(`${tx}/${ty}`, await dem(ez, tx, ty));
  const home = tiles.get(`${Math.floor(x / k)}/${Math.floor(y / k)}`);
  if (!home) return null;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const gx = x0 + i, gy = y0 + j, t = tiles.get(`${T(gx)}/${T(gy)}`);
    if (t) out[j * N + i] = t[(gy - T(gy) * DEM) * DEM + gx - T(gx) * DEM];
    else out[j * N + i] = home[Math.min(DEM - 1, Math.max(0, gy - Math.floor(y / k) * DEM)) * DEM + Math.min(DEM - 1, Math.max(0, gx - Math.floor(x / k) * DEM))];
  }
  return { h: out, N, n };
}

/** The place where a line of equal height crosses the edge between two grid points. */
const cut = (a: number, b: number, v: number) => (v - a) / (b - a);

function contours(h: Float32Array, N: number, n: number, step: number, strong: number): [Path2D, Path2D] {
  const thin = new Path2D(), bold = new Path2D(), s = PX / n;
  for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
    const o = j * N + i, a = h[o], b = h[o + 1], c = h[o + N], d = h[o + N + 1], lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
    for (let v = (Math.floor(lo / step) + 1) * step; v <= hi; v += step) {
      if (v <= 0.5) continue; // no lines on the sea
      const p: number[] = [];
      if (a < v !== b < v) p.push(i + cut(a, b, v), j);
      if (b < v !== d < v) p.push(i + 1, j + cut(b, d, v));
      if (c < v !== d < v) p.push(i + cut(c, d, v), j + 1);
      if (a < v !== c < v) p.push(i, j + cut(a, c, v));
      const to = Math.round(v / step) % Math.round(strong / step) ? thin : bold;
      for (let q = 0; q + 3 < p.length; q += 4) { to.moveTo((p[q] - 0.5) * s, (p[q + 1] - 0.5) * s); to.lineTo((p[q + 2] - 0.5) * s, (p[q + 3] - 0.5) * s); }
    }
  }
  return [thin, bold];
}

const ROADS: [string, string, number][] = [ // casing, colour, least width in pixels
  ['', 'rgba(110,84,56,.9)', 1.4], ['', 'rgba(120,96,66,.95)', 2], ['rgba(120,112,100,.7)', '#ffffff', 2.4], ['rgba(110,104,94,.8)', '#ffffff', 3.6], ['rgba(150,110,30,.9)', '#ffd84d', 5], ['rgba(150,70,20,.95)', '#f59a3c', 7],
];

async function draw({ z, x, y }: MapJob): Promise<ImageBitmap | null> {
  const vz = Math.min(LEVEL, z), k = 2 ** (z - vz);
  const [land, map] = await Promise.all([relief(z, x, y), z >= 8 ? shapes(Math.floor(x / k), Math.floor(y / k), vz) : null]);
  if (!land && !map) return null;
  const c = new OffscreenCanvas(PX, PX), g = c.getContext('2d')!, metres = (40075016.7 / 2 ** z) * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z))));
  g.fillStyle = '#f2efe4'; g.fillRect(0, 0, PX, PX);
  const size = PX * k, u = EXT / size, inTile = () => g.setTransform(size / EXT, 0, 0, size / EXT, -(x % k) * PX, -(y % k) * PX), plain = () => g.setTransform(1, 0, 0, 1, 0, 0);
  const area = (p: Path2D, f: string) => { g.fillStyle = f; g.fill(p, 'evenodd'); };
  g.lineJoin = g.lineCap = 'round';
  if (map) {
    inTile();
    area(map.farm, '#efead2'); area(map.grass, '#e3ebc9'); area(map.town, '#e6ddd3'); area(map.rock, '#dedad2'); area(map.sand, '#f5e8bb'); area(map.wood, '#cbdfb8');
    plain();
  }
  if (land) {
    const { h, N, n } = land, cell = metres / n;
    const im = new ImageData(n, n), slope = 0.9 / (2 * cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = (j + 1) * N + i + 1, gx = (h[o + 1] - h[o - 1]) * slope, gz = (h[o + N] - h[o - N]) * slope;
      // light from the north-west, as on every map
      const v = (0.5 * gx + 0.5 * gz + 0.707) / Math.sqrt(1 + gx * gx + gz * gz) / 0.707 - 1, q = (j * n + i) * 4;
      if (v > 0) { im.data[q] = im.data[q + 1] = 255; im.data[q + 2] = 236; im.data[q + 3] = Math.min(150, v * 300); }
      else { im.data[q] = 58; im.data[q + 1] = 54; im.data[q + 2] = 84; im.data[q + 3] = Math.min(140, -v * 155); }
    }
    const t = new OffscreenCanvas(n, n);
    t.getContext('2d')!.putImageData(im, 0, 0);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(t, 0, 0, PX, PX);
    const step = z >= 14 ? 20 : z === 13 ? 40 : z === 12 ? 100 : z === 11 ? 200 : 0;
    if (step) {
      const [thin, bold] = contours(h, N, n, step, step * 5);
      g.strokeStyle = 'rgba(164,108,52,.5)'; g.lineWidth = 1; g.stroke(thin);
      g.strokeStyle = 'rgba(150,92,40,.8)'; g.lineWidth = 1.7; g.stroke(bold);
    }
  }
  if (map) {
    inTile();
    area(map.sea, '#a9d2ec'); area(map.lake, '#a9d2ec');
    g.strokeStyle = '#4e93bd'; g.lineWidth = 1.2 * u; g.stroke(map.lake); g.stroke(map.sea);
    g.lineWidth = (z >= 13 ? 1.8 : 1.1) * u; g.stroke(map.streams);
    const wide = (i: number) => Math.max(ROADS[i][2] * (z >= 14 ? 1 : z === 13 ? 0.7 : 0.5), (map.roads[i].width / metres) * PX);
    map.roads.forEach((r, i) => {
      if ((i < 1 && z < 14) || (i < 3 && z < 13)) return;
      if (ROADS[i][0]) { g.strokeStyle = ROADS[i][0]; g.lineWidth = (wide(i) + 1.8) * u; g.stroke(r.path); }
    });
    map.roads.forEach((r, i) => {
      if ((i < 1 && z < 14) || (i < 3 && z < 13)) return;
      if (i === 0) g.setLineDash([7 * u, 5 * u]);
      g.strokeStyle = ROADS[i][1]; g.lineWidth = wide(i) * u; g.stroke(r.path);
      g.setLineDash([]);
    });
    if (z >= 13) for (const p of map.roofs) area(p, '#5f5a55');
    plain();
  }
  return c.transferToImageBitmap();
}

let line = Promise.resolve();
ctx.onmessage = (e: MessageEvent<MapJob>) => {
  // one after the other: a map can wait, the flight cannot
  line = line.then(async () => {
    const image = await draw(e.data).catch(() => null);
    ctx.postMessage({ key: e.data.key, image } satisfies MapReply, image ? [image] : []);
  });
};
