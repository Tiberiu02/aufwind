/// <reference lib="webworker" />
/**
 * Builds terrain nodes off the main thread: downloads and decodes elevation and imagery,
 * samples heights with exact tile-to-tile continuity, computes normals and finds water.
 */
import { blobOf, download } from '../core/net';
import { fill } from '../world/sources';
import { EXT, LEVEL, paintMap, shapes, type Shapes } from './mapPaint';
import { vegetation } from './lidar';
import { down, unveil } from './veil';
import type { FromWorker, GridRequest, InitMsg, NodeRequest, ToWorker } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let cfg: InitMsg;
const DEM = 512;

// ------------------------------------------------------------------ elevation tiles

type Dem = Float32Array | null;
const demCache = new Map<string, Promise<Dem>>();
/** A megabyte each, in every worker; phones have little to spare. */
const demKeep = () => (cfg.cells > 32 ? 56 : 32);
let demCanvas: OffscreenCanvasRenderingContext2D | null = null;

const getBlob = (url: string, signal?: AbortSignal) => download(url, blobOf, signal);

/**
 * WebKit on Linux, and perhaps Safari, now and then hands a worker the memory of another worker's
 * picture: the heights then hold a piece of a photo, or the photo looks like coloured noise. What
 * cannot be right is decoded once more.
 */
async function decodeDem(blob: Blob): Promise<Float32Array> {
  const h = new Float32Array(DEM * DEM);
  for (let go = 0; go < 9; go++) {
    if (go) await new Promise((f) => setTimeout(f, 15 * go));
    let wrong = 0;
    // at first all at once, later in slices of a height that no other picture has
    for (let y = 0, high = go ? 200 - go * 7 : DEM; y < DEM; y += high) {
      const n = Math.min(high, DEM - y), bmp = await createImageBitmap(blob, 0, y, DEM, n, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const g = go || !demCanvas ? new OffscreenCanvas(DEM, n).getContext('2d', { willReadFrequently: true })! : demCanvas;
      if (!go) demCanvas = g;
      g.globalCompositeOperation = 'copy';
      g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, DEM, n).data;
      bmp.close(); // not before the pixels are read
      for (let i = y * DEM, j = 0; j < px.length; i++, j += 4) { const v = (h[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768); if (px[j + 3] < 255 || v < -600 || v > 9000) wrong++; }
    }
    if (wrong < 40) break;
  }
  despike(h);
  return h;
}

/** Some browsers add noise to canvas reads as a privacy measure; one flipped bit is a 256 m spike. */
function despike(h: Float32Array) {
  for (let y = 0; y < DEM; y++) {
    for (let x = 0; x < DEM; x++) {
      const i = y * DEM + x;
      const a = h[x > 0 ? i - 1 : i + 1], b = h[x < DEM - 1 ? i + 1 : i - 1];
      const c = h[y > 0 ? i - DEM : i + DEM], d = h[y < DEM - 1 ? i + DEM : i - DEM];
      const m = (a + b + c + d) / 4;
      if (Math.abs(h[i] - m) > 120 && Math.abs(a - b) < 90 && Math.abs(c - d) < 90) h[i] = m;
    }
  }
}

function dem(z: number, x: number, y: number): Promise<Dem> {
  const n = 2 ** z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  const key = `${z}/${x}/${y}`;
  let p = demCache.get(key);
  if (p) {
    demCache.delete(key); // refresh its place in the LRU order
    demCache.set(key, p);
    return p;
  }
  p = getBlob(fill(cfg.elevationUrl, z, x, y)).then((b) => (b ? decodeDem(b) : null));
  p.catch(() => demCache.delete(key));
  demCache.set(key, p);
  if (demCache.size > demKeep()) demCache.delete(demCache.keys().next().value!);
  return p;
}

/** The deepest elevation level that exists here, at most `z`. `x`, `y`: fractional tile at level `z`. */
async function demLevel(z: number, x: number, y: number): Promise<number> {
  for (let l = Math.min(z, cfg.elevationMax); l > 0; l--) {
    const s = 2 ** (l - z);
    if (l <= 12 || (await dem(l, Math.floor(x * s), Math.floor(y * s)))) return l;
  }
  return 0;
}

/**
 * A window of elevation pixels that may span several tiles. `x0`, `y0` are global pixel
 * coordinates at level z; missing tiles are filled by clamping.
 * @param core first and last pixel that have to be exact, x, y, x, y. What lies in other tiles is only taken
 * from them if they are there already: a tile weighs as much as ten photos.
 */
async function window(z: number, x0: number, y0: number, w: number, h: number, core?: [number, number, number, number]): Promise<Float32Array> {
  const out = new Float32Array(w * h);
  const tx0 = Math.floor(x0 / DEM), ty0 = Math.floor(y0 / DEM), tx1 = Math.floor((x0 + w - 1) / DEM), ty1 = Math.floor((y0 + h - 1) / DEM);
  const jobs: Promise<Dem>[] = [], A = core?.map((v, i) => (Math.floor(v / DEM) + +(i > 1)) * DEM - +(i > 1)); // first and last pixel of the tiles that are needed
  let spared = false;
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const spare = !!A && (tx * DEM < A[0] || ty * DEM < A[1] || tx * DEM > A[2] || ty * DEM > A[3]) && !demCache.has(`${z}/${tx}/${ty}`);
    spared ||= spare;
    // no line: better no piece at all, and another try later, than one at the height of the sea
    jobs.push(spare ? Promise.resolve(null) : dem(z, tx, ty));
  }
  const tiles = await Promise.all(jobs);
  const nx = tx1 - tx0 + 1;
  let holes = false;
  for (let j = 0; j < h; j++) {
    const gy = y0 + j, ty = Math.floor(gy / DEM), py = gy - ty * DEM;
    for (let i = 0; i < w; i++) {
      const gx = x0 + i, tx = Math.floor(gx / DEM);
      const t = tiles[(ty - ty0) * nx + tx - tx0];
      if (t) out[j * w + i] = t[py * DEM + gx - tx * DEM];
      else { out[j * w + i] = NaN; holes = true; }
    }
  }
  if (spared && holes) await extend(out, z, x0, y0, w, h, A!);
  else if (holes) patch(out, w, h);
  return out;
}

/**
 * Goes on beyond the tiles that are there, `A`, with the shape of the ground in the coarser tile that
 * every piece needs anyway, or as if turned about the edge.
 */
async function extend(a: Float32Array, z: number, x0: number, y0: number, w: number, h: number, A: number[]) {
  const k = DEM * 4, lx = Math.floor(A[0] / k), ly = Math.floor(A[1] / k), L = await demCache.get(`${z - 2}/${lx}/${ly}`)?.catch(() => null);
  const low = (x: number, y: number) => {
    if (!L || x < lx * k || y < ly * k || x >= (lx + 1) * k || y >= (ly + 1) * k) return NaN;
    const u = Math.min(DEM - 1.001, Math.max(0, (x + 0.5) / 4 - 0.5 - lx * DEM)), v = Math.min(DEM - 1.001, Math.max(0, (y + 0.5) / 4 - 0.5 - ly * DEM)), i = u | 0, j = v | 0, f = u - i, g = v - j, o = j * DEM + i;
    return (L[o] * (1 - f) + L[o + 1] * f) * (1 - g) + (L[o + DEM] * (1 - f) + L[o + DEM + 1] * f) * g;
  };
  const at = (x: number, y: number) => a[Math.min(h - 1, Math.max(0, y - y0)) * w + Math.min(w - 1, Math.max(0, x - x0))];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const o = j * w + i;
    if (a[o] === a[o]) continue;
    const x = x0 + i, y = y0 + j, ex = Math.min(A[2], Math.max(A[0], x)), ey = Math.min(A[3], Math.max(A[1], y)), e = at(ex, ey), c = low(x, y) - low(ex, ey);
    a[o] = c === c ? e + c : 2 * e - at(2 * ex - x, 2 * ey - y);
  }
  patch(a, w, h);
}

function patch(a: Float32Array, w: number, h: number) {
  for (let pass = 0; pass < Math.max(w, h); pass++) {
    let left = false;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i;
      if (a[k] === a[k]) continue;
      const l = i > 0 ? a[k - 1] : NaN, r = i < w - 1 ? a[k + 1] : NaN, u = j > 0 ? a[k - w] : NaN, d = j < h - 1 ? a[k + w] : NaN;
      const v = l === l ? l : u === u ? u : r === r ? r : d;
      if (v === v) a[k] = v; else left = true;
    }
    if (!left) return;
  }
  for (let k = 0; k < a.length; k++) if (a[k] !== a[k]) a[k] = 0;
}

// ------------------------------------------------------------------ node geometry

/** Heights at the corners of an N x N grid over the node, with `pad` more on every side, which may be `rough`. */
async function sample(m: NodeRequest, N: number, pad: number, rough = false) {
  // Level at which one elevation pixel is one cell: 512 px tiles, N cells per node.
  const shift = Math.log2(DEM / N);
  const want = m.z - shift;
  const fx = (m.x + 0.5) / 2 ** shift, fy = (m.y + 0.5) / 2 ** shift;
  const l = await demLevel(want, fx, fy);
  const step = 2 ** (l - want); // elevation pixels per cell, <= 1
  const M = N + 1 + 2 * pad;
  const H = new Float32Array(M * M);
  const gx = m.x * N * step, gy = m.y * N * step; // global pixel position of the node corner
  const core: [number, number, number, number] | undefined = rough ? [Math.floor(gx), Math.floor(gy), Math.ceil(gx + N * step) - 1, Math.ceil(gy + N * step) - 1] : undefined;

  if (step >= 1) {
    // Vertices sit on pixel corners: average the four pixels around each.
    const W = M + 1;
    const p = await window(l, gx - pad - 1, gy - pad - 1, W, W, core);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const k = j * W + i;
      H[j * M + i] = (p[k] + p[k + 1] + p[k + W] + p[k + W + 1]) * 0.25;
    }
  } else {
    // Finer than the data: cubic interpolation keeps slopes smooth.
    const x0 = Math.floor(gx - pad * step - 0.5) - 1, y0 = Math.floor(gy - pad * step - 0.5) - 1;
    const W = Math.ceil((N + 2 * pad) * step) + 5;
    const p = await window(l, x0, y0, W, W, core);
    const tmp = new Float32Array(W * M);
    const wx = new Float32Array(4);
    for (let i = 0; i < M; i++) {
      const u = gx + (i - pad) * step - 0.5 - x0, iu = Math.floor(u);
      cubic(u - iu, wx);
      for (let j = 0; j < W; j++) {
        const k = j * W + iu;
        tmp[j * M + i] = p[k - 1] * wx[0] + p[k] * wx[1] + p[k + 1] * wx[2] + p[k + 2] * wx[3];
      }
    }
    for (let j = 0; j < M; j++) {
      const v = gy + (j - pad) * step - 0.5 - y0, iv = Math.floor(v);
      cubic(v - iv, wx);
      for (let i = 0; i < M; i++) {
        H[j * M + i] = tmp[(iv - 1) * M + i] * wx[0] + tmp[iv * M + i] * wx[1] + tmp[(iv + 1) * M + i] * wx[2] + tmp[(iv + 2) * M + i] * wx[3];
      }
    }
  }
  return { H, M, step };
}

/** Relief picture: slopes for the light, cavities for the shade in gullies, both from the full elevation data. */
async function buildRelief(m: NodeRequest) {
  const N = cfg.relief, pad = 12, { H, M } = await sample(m, N, pad, true), out = new Uint8Array(N * N * 4), cell = m.size / N;
  // running sums give the mean height around every point
  const S = new Float64Array((M + 1) * (M + 1));
  for (let j = 0; j < M; j++) { let r = 0; for (let i = 0; i < M; i++) { r += H[j * M + i]; S[(j + 1) * (M + 1) + i + 1] = S[j * (M + 1) + i + 1] + r; } }
  const mean = (i: number, j: number, r: number) => {
    const x0 = i - r, x1 = i + r + 1, y0 = j - r, y1 = j + r + 1, W = M + 1;
    return (S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
  };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    // pixel centres lie between four corners
    const x = i + pad, y = j + pad, k = y * M + x, a = H[k], b = H[k + 1], c = H[k + M], d = H[k + M + 1];
    const nx = (a + c - b - d) / (2 * cell), nz = (a + b - c - d) / (2 * cell), q = 1 / Math.sqrt(nx * nx + nz * nz + 1), o = (j * N + i) * 4;
    const h = (a + b + c + d) / 4, near = (h - mean(x, y, 2)) / (2 * cell), wide = (h - mean(x, y, 11)) / (11 * cell);
    // a little noise hides the steps of eight bits on smooth slopes
    out[o] = Math.round((nx * q * 0.5 + 0.5) * 254 + Math.random() - 0.5);
    out[o + 1] = Math.round((nz * q * 0.5 + 0.5) * 254 + Math.random() - 0.5);
    out[o + 2] = Math.max(0, Math.min(255, Math.round(128 + near * 260 + wide * 300)));
  }
  return out;
}

async function buildHeights(m: NodeRequest) {
  const N = cfg.cells, { H, M, step } = await sample(m, N, 1); // one more all around tells what is level

  const V = N + 1;
  const heights = new Float32Array(V * V);
  const surface = new Int8Array(V * V * 2);
  const eps = 0.004 + 0.02 * Math.max(0, 1 - step);
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const k = (j + 1) * M + i + 1, o = j * V + i;
    const h = H[k];
    heights[o] = h;
    if (h < min) min = h;
    if (h > max) max = h;
    const l0 = H[k - 1], r0 = H[k + 1], u0 = H[k - M], d0 = H[k + M];
    // Lakes and the sea are perfectly level in the elevation data; land almost never is.
    const flat = Math.abs(l0 - h) < eps && Math.abs(r0 - h) < eps && Math.abs(u0 - h) < eps && Math.abs(d0 - h) < eps;
    surface[o * 2] = flat || h < -0.4 ? 127 : 0;
    surface[o * 2 + 1] = h < 0.35 ? 127 : 0; // the sea; none of the sites has land this low
  }
  return { heights, surface, min, max };
}

function cubic(t: number, w: Float32Array) {
  const t2 = t * t, t3 = t2 * t;
  w[0] = -0.5 * t3 + t2 - 0.5 * t;
  w[1] = 1.5 * t3 - 2.5 * t2 + 1;
  w[2] = -1.5 * t3 + 2 * t2 + 0.5 * t;
  w[3] = 0.5 * t3 - 0.5 * t2;
}

// ------------------------------------------------------------------ imagery

const IMG = 512;
let thumb: OffscreenCanvasRenderingContext2D | null = null;

/** Does a quarter of a small photo look like elevation data, with nearly no change in red and much in green? */
function heightsInstead(c: Uint8Array) {
  for (let q = 0; q < 4; q++) {
    let r = 0, r2 = 0, g = 0, g2 = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { const o = (((q >> 1) * 32 + y) * 64 + (q & 1) * 32 + x) * 4; r += c[o]; r2 += c[o] * c[o]; g += c[o + 1]; g2 += c[o + 1] * c[o + 1]; }
    if (r2 / 1024 - (r / 1024) ** 2 < 8 && g2 / 1024 - (g / 1024) ** 2 > 500) return true;
  }
  return false;
}

async function buildImage(m: NodeRequest, signal: AbortSignal, again = 0): Promise<{ canvas: OffscreenCanvas | null; colors: Uint8Array | null }> {
  // A 512 px node picture is four 256 px map tiles, one level deeper.
  const cv = new OffscreenCanvas(IMG, IMG);
  const g = cv.getContext('2d', { alpha: false })!;
  g.imageSmoothingQuality = 'high';
  const z = m.z + 1;
  let any = false;
  const used: ImageBitmap[] = [];
  if (z <= cfg.imageryMax) {
    await Promise.all([0, 1, 2, 3].map(async (q) => {
      const x = m.x * 2 + (q & 1), y = m.y * 2 + (q >> 1);
      const ok = await drawTile(g, z, x, y, (q & 1) * 256, (q >> 1) * 256, 256, signal, used);
      any ||= ok;
    }));
  } else {
    any = await drawTile(g, z - 1, m.x, m.y, 0, 0, IMG, signal, used);
  }
  if (!any) return { canvas: null, colors: null };
  if (cfg.paint) await paintMap(g, m.z, m.x, m.y, IMG, m.size);
  if (cfg.veil) unveil(g, IMG, cfg.veil);
  if (!thumb) {
    thumb = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true })!;
    thumb.imageSmoothingQuality = 'medium';
  }
  thumb.drawImage(cv, 0, 0, 64, 64);
  const colors = new Uint8Array(thumb.getImageData(0, 0, 64, 64).data.buffer);
  for (const b of used) b.close(); // everything is drawn now
  if (again < 3 && heightsInstead(colors)) return buildImage(m, signal, again + 1);
  return { canvas: cv, colors };
}

let dot: OffscreenCanvasRenderingContext2D | null = null;
/** Nothing but white? */
function white(b: ImageBitmap) {
  dot ??= new OffscreenCanvas(2, 2).getContext('2d', { willReadFrequently: true })!;
  dot.drawImage(b, 0, 0, 2, 2);
  return dot.getImageData(0, 0, 2, 2).data.every((v) => v > 250);
}

/** Draws a map tile; if it does not exist, the matching part of the closest coarser one. */
async function drawTile(g: OffscreenCanvasRenderingContext2D, z: number, x: number, y: number, dx: number, dy: number, ds: number, signal: AbortSignal, used: ImageBitmap[]): Promise<boolean> {
  for (let up = 0; up < 6; up++) {
    const zz = z - up;
    if (zz < 1) return false;
    if (zz > cfg.imageryMax) continue;
    // no answer for a long time: a coarser picture is better than none
    const blob = await download(fill(cfg.imageryUrl, zz, x >> up, y >> up), blobOf, signal, 3).catch((e) => { if (signal.aborted || !navigator.onLine) throw e; return null; });
    if (!blob || blob.size < 100) continue;
    const f = 2 ** up, edge = cfg.paint && up > 0, near = new Map<string, Blob>();
    if (edge) {
      // Enlarged across the border of a map tile: without its neighbours a straight edge would show.
      const l = x % f === 0 ? -1 : x % f === f - 1 ? 1 : 0, t = y % f === 0 ? -1 : y % f === f - 1 ? 1 : 0;
      await Promise.all([[l, 0], [0, t], [l, t]].map(async ([i, j]) => {
        if (!i && !j) return;
        const b = await getBlob(fill(cfg.imageryUrl, zz, (x >> up) + i, (y >> up) + j), signal).catch(() => null);
        if (b && b.size >= 100) near.set(`${i}/${j}`, b);
      }));
    }
    const decode = (b: Blob) => createImageBitmap(b, { colorSpaceConversion: 'none' }).catch(() => null), bmp = await decode(blob);
    if (!bmp) continue;
    used.push(bmp);
    if (up < 5 && blob.size < 2600 && white(bmp)) continue; // beyond the border of the country; coarser pictures often go on there
    const W = bmp.width, s = W / f, sx = (x % f) * s, sy = (y % f) * s;
    if (!near.size) g.drawImage(cfg.space && zz <= cfg.space.upTo ? down(bmp, cfg.space) : bmp, sx, sy, s, s, dx, dy, ds, ds);
    else {
      const M = 2, t = new OffscreenCanvas(s + 2 * M, s + 2 * M), q = t.getContext('2d')!;
      q.drawImage(bmp, sx, sy, s, s, 0, 0, t.width, t.height); // should a neighbour be missing
      q.drawImage(bmp, M - sx, M - sy);
      for (const [k, b] of near) {
        const n = await decode(b), [i, j] = k.split('/').map(Number);
        if (n) { used.push(n); q.drawImage(n, i * W - sx + M, j * W - sy + M); }
      }
      g.drawImage(t, M, M, s, s, dx, dy, ds, ds);
    }
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ cover and bare ground

const WIDE = [1.6, 3, 4, 6.2, 8.5, 14]; // metres, in the order of the road classes in mapPaint

/** Draws map shapes into the channels of one picture; `lighter` keeps the channels apart. */
async function drawCover(m: NodeRequest, px: number): Promise<{ a: Uint8ClampedArray; b: Uint8ClampedArray } | null> {
  if (m.z < LEVEL - 1) return null;
  const jobs: { s: Shapes; dx: number; dy: number; size: number; metres: number }[] = [];
  if (m.z < LEVEL) {
    await Promise.all([0, 1, 2, 3].map(async (q) => {
      const s = await shapes(m.x * 2 + (q & 1), m.y * 2 + (q >> 1));
      if (s) jobs.push({ s, dx: (q & 1) * px / 2, dy: (q >> 1) * px / 2, size: px / 2, metres: m.size / 2 });
    }));
  } else {
    const k = 2 ** (m.z - LEVEL), s = await shapes(Math.floor(m.x / k), Math.floor(m.y / k));
    if (s) jobs.push({ s, dx: -(m.x % k) * px, dy: -(m.y % k) * px, size: px * k, metres: m.size * k });
  }
  if (!jobs.length) return null;
  const one = new OffscreenCanvas(px, px).getContext('2d', { willReadFrequently: true })!, two = new OffscreenCanvas(px, px).getContext('2d', { willReadFrequently: true })!;
  for (const g of [one, two]) { g.fillStyle = '#000'; g.fillRect(0, 0, px, px); g.globalCompositeOperation = 'lighter'; g.lineCap = g.lineJoin = 'round'; }
  for (const { s, dx, dy, size, metres } of jobs) {
    const k = size / EXT, unit = EXT / metres;
    for (const g of [one, two]) {
      g.save();
      g.beginPath();
      g.rect(Math.max(0, dx), Math.max(0, dy), Math.min(px, dx + size) - Math.max(0, dx), Math.min(px, dy + size) - Math.max(0, dy));
      g.clip();
      g.setTransform(k, 0, 0, k, dx, dy);
    }
    one.fillStyle = '#f00';
    one.fill(s.lake, 'evenodd'); one.fill(s.sea, 'evenodd');
    s.roads.forEach((r, i) => { one.strokeStyle = i < 2 ? '#00f' : '#0f0'; one.lineWidth = Math.max(WIDE[i], (metres / size) * 0.7) * unit; one.stroke(r.path); });
    two.fillStyle = '#f00';
    for (const r of s.roofs) two.fill(r, 'evenodd');
    two.fillStyle = '#0f0'; two.fill(s.wood, 'evenodd');
    two.fillStyle = '#00f'; two.fill(s.rock, 'evenodd');
    one.restore(); two.restore();
  }
  return { a: one.getImageData(0, 0, px, px).data, b: two.getImageData(0, 0, px, px).data };
}

/** Grow a mask by one pixel. */
function grow(a: Uint8Array, n: number) {
  const t = a.slice();
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const o = y * n + x;
    if (t[o]) continue;
    if ((x && t[o - 1]) || (x < n - 1 && t[o + 1]) || (y && t[o - n]) || (y < n - 1 && t[o + n])) a[o] = 1;
  }
}

/** Mean over a square, ignoring pixels of no weight. */
function average(v: Float32Array, w: Float32Array, n: number, r: number) {
  const A = new Float64Array((n + 1) * (n + 1)), B = new Float64Array((n + 1) * (n + 1)), W = n + 1, out = new Float32Array(n * n), dens = new Float32Array(n * n);
  for (let y = 0; y < n; y++) { let p = 0, q = 0; for (let x = 0; x < n; x++) { const o = y * n + x; p += v[o] * w[o]; q += w[o]; A[(y + 1) * W + x + 1] = A[y * W + x + 1] + p; B[(y + 1) * W + x + 1] = B[y * W + x + 1] + q; } }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(n, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(n, y + r + 1), o = y * n + x;
    const s = A[y1 * W + x1] - A[y0 * W + x1] - A[y1 * W + x0] + A[y0 * W + x0], c = B[y1 * W + x1] - B[y0 * W + x1] - B[y1 * W + x0] + B[y0 * W + x0];
    out[o] = c > 0.5 ? s / c : -1;
    dens[o] = c / ((x1 - x0) * (y1 - y0));
  }
  return { out, dens };
}

/**
 * Cars, hay bales, gliders laid out on launch: small things that stand out from the even ground
 * around them. They would lie there as flat stains. Rocky ground is full of contrast and stays.
 */
function clutter(px: Uint8ClampedArray, lum: Float32Array, obj: Uint8Array, geo: Uint8Array, cov: Uint8ClampedArray | null, n: number, mpp: number) {
  const N2 = n * n, w = new Float32Array(N2), sat = new Float32Array(N2), odd = new Uint8Array(N2);
  for (let o = 0; o < N2; o++) {
    w[o] = obj[o] ? 0 : 1;
    const r = px[o * 4], g = px[o * 4 + 1], b = px[o * 4 + 2];
    sat[o] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  const R = Math.round(8 / mpp), near = average(lum, w, n, R).out, ns = average(sat, w, n, R).out;
  for (let o = 0; o < N2; o++) {
    if (obj[o] || near[o] < 0 || (cov && cov[o * 4] > 60)) continue;
    const d = lum[o] - near[o];
    if (d > 30 || d < -30 || Math.abs(sat[o] - ns[o]) > 42) odd[o] = 1;
  }
  const busy = average(Float32Array.from(odd), new Float32Array(N2).fill(1), n, Math.round(22 / mpp)).out;
  const seen = new Uint8Array(N2), stack: number[] = [], part: number[] = [];
  for (let s = 0; s < N2; s++) {
    if (!odd[s] || seen[s]) continue;
    let x0 = n, x1 = 0, y0 = n, y1 = 0;
    part.length = 0;
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const o = stack.pop()!, x = o % n, y = (o / n) | 0;
      part.push(o);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const q of [x ? o - 1 : -1, x < n - 1 ? o + 1 : -1, y ? o - n : -1, y < n - 1 ? o + n : -1]) if (q >= 0 && odd[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    const area = part.length * mpp * mpp, wide = Math.max(x1 - x0, y1 - y0) * mpp, nx = geo[s * 4] / 127 - 1, nz = geo[s * 4 + 1] / 127 - 1, paved = (cov ? cov[s * 4 + 1] > 60 : false) || nx * nx + nz * nz < 0.005;
    if (area < 130 && wide < 22 && (busy[s] < 0.22 || (paved && busy[s] < 0.6))) for (const o of part) obj[o] = 1;
  }
}

const GROUND = 128, MEADOW = [112, 114, 80];
let photoSmall: OffscreenCanvasRenderingContext2D | null = null;

/**
 * Finds what is painted on the ground in the photo, trees, houses and the shadows they cast, and
 * the colour of the ground without it. Those things stand there in three dimensions.
 */
function strip(m: NodeRequest, image: OffscreenCanvas | null, geo: Uint8Array, cov: { a: Uint8ClampedArray; b: Uint8ClampedArray } | null, veg: Uint8Array | null) {
  const n = cfg.relief, mask = new Uint8Array(n * n * 4), ground = new Uint8Array(GROUND * GROUND * 4).fill(255), mpp = m.size / n;
  photoSmall ??= new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true })!;
  photoSmall.imageSmoothingQuality = 'high';
  photoSmall.fillStyle = '#6b7355'; photoSmall.fillRect(0, 0, n, n);
  if (image) photoSmall.drawImage(image, 0, 0, n, n);
  const px = photoSmall.getImageData(0, 0, n, n).data, N2 = n * n, lum = new Float32Array(N2), obj = new Uint8Array(N2);
  for (let o = 0; o < N2; o++) lum[o] = px[o * 4] * 0.3 + px[o * 4 + 1] * 0.59 + px[o * 4 + 2] * 0.11;
  const fine = mpp < 3.6; // in coarser pictures single things cannot be told apart
  if (cov) for (let o = 0; o < N2; o++) { mask[o * 4] = cov.a[o * 4]; mask[o * 4 + 1] = cov.a[o * 4 + 1]; mask[o * 4 + 2] = cov.a[o * 4 + 2]; }
  if (veg) for (let o = 0; o < N2; o++) { geo[o * 4 + 3] = veg[o]; if (veg[o] > 8) obj[o] = 1; }
  else if (cov && fine) {
    const one = new Float32Array(N2).fill(1), around = average(lum, one, n, Math.round(14 / mpp)).out;
    for (let o = 0; o < N2; o++) {
      const r = px[o * 4], g = px[o * 4 + 1], b = px[o * 4 + 2], wood = cov.b[o * 4 + 1] > 127, green = g > r * 0.99 && g > b * 1.04;
      const tree = cfg.paint ? wood : wood ? lum[o] < 122 && (green || lum[o] < 78) : green && lum[o] < around[o] * 0.8 && lum[o] < 84;
      if (tree) { obj[o] = 1; geo[o * 4 + 3] = 55; }
    }
  }
  else for (let o = 0; o < N2; o++) {
    // far away the map, and beyond it only the colour, tells forest from pasture
    const r = px[o * 4], g = px[o * 4 + 1], b = px[o * 4 + 2];
    if (cov && cov.b[o * 4 + 1] > 127 && lum[o] < 116 && g > r * 0.92) geo[o * 4 + 3] = 45;
    else if (lum[o] < 76 && g > r * 0.96 && g > b * 0.98) geo[o * 4 + 3] = Math.min(45, (76 - lum[o]) * 2.6);
  }
  if (fine) {
    if (cov) for (let o = 0; o < N2; o++) if (cov.b[o * 4] > 60) obj[o] = 1;
    grow(obj, n);
    if (mpp < 1.2) grow(obj, n);
    // Shadows are much darker than the open ground around them and touch the thing that casts them.
    const w = new Float32Array(N2);
    for (let o = 0; o < N2; o++) w[o] = obj[o] ? 0 : 1;
    const open = average(lum, w, n, Math.max(3, Math.round(16 / mpp))), dark = new Uint8Array(N2);
    for (let o = 0; o < N2; o++) if (!obj[o] && open.dens[o] < 0.985 && open.out[o] > 0 && lum[o] < open.out[o] * 0.72 && !(cov && cov.a[o * 4] > 60)) dark[o] = 1;
    for (let o = 0; o < N2; o++) if (dark[o]) obj[o] = 1;
    if (image && mpp < 1.4 && !cfg.paint) clutter(px, lum, obj, geo, cov?.a ?? null, n, mpp);
    grow(obj, n);
  } else if (!veg) obj.fill(0);
  // soft edges
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += obj[Math.min(n - 1, Math.max(0, y + j)) * n + Math.min(n - 1, Math.max(0, x + i))];
    mask[(y * n + x) * 4 + 3] = (s * 255) / 9;
  }
  // ---- colour of the open ground, holes filled from further and further around
  // What little ground shows between trees often lies in their shade, and says nothing about its colour.
  const guess = !cfg.paint, one = new Float32Array(N2).fill(1), grove = guess && fine ? average(Float32Array.from(obj), one, n, Math.round(40 / mpp)).out : null;
  let W = n, c = new Float32Array(N2 * 4);
  // A satellite's pixels are too wide for single trees: there the picture itself is the ground, and nothing is guessed that the next tile would guess differently.
  if (cfg.paint) for (let o = 0; o < N2; o++) obj[o] = cov && fine && cov.b[o * 4] > 60 ? 1 : 0;
  // From far away woods, water and blue shade are left out by their colour.
  const other = (o: number) => geo[o * 4 + 3] > 20 || (px[o * 4 + 2] > px[o * 4] * 1.15 && px[o * 4 + 2] > px[o * 4 + 1] * 0.92);
  for (let o = 0; o < N2; o++) { const w = obj[o] ? 0.0005 : cov && cov.a[o * 4] > 60 ? 0.0002 : grove ? (lum[o] < 58 ? 1 - 0.99 * Math.min(1, Math.max(0, grove[o] * 5 - 0.75)) : 1) : guess && other(o) ? 0.01 : 1; for (let k = 0; k < 3; k++) c[o * 4 + k] = px[o * 4 + k] * w; c[o * 4 + 3] = w; }
  const pyr: { c: Float32Array; n: number }[] = [];
  while (W > 1) {
    const h = W >> 1, d = new Float32Array(h * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) for (let k = 0; k < 4; k++) { const o = (y * 2 * W + x * 2) * 4 + k; d[(y * h + x) * 4 + k] = c[o] + c[o + 4] + c[o + W * 4] + c[o + W * 4 + 4]; }
    c = d; W = h;
    pyr.push({ c, n: h });
  }
  // Without open ground within some 25 m it is an ordinary meadow. Looking further would lead every piece
  // to another colour, and a straight line would show where two of them meet in a wood.
  const far = guess ? Math.max(0, pyr.findIndex((p) => m.size / p.n > 18)) : pyr.length - 1;
  let up: Float32Array | null = null;
  for (let l = far; l >= 0; l--) {
    const { c: q, n: h } = pyr[l], r = new Float32Array(h * h * 3), full = (n / h) ** 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) {
      const o = y * h + x, w = q[o * 4 + 3], t = Math.min(1, (w / full) * 3);
      for (let k = 0; k < 3; k++) {
        let below = q[o * 4 + k] / w;
        if (!up && guess) below = MEADOW[k];
        else if (up) {
          // bilinear from the coarser level
          const H2 = h >> 1, u = Math.max(0, Math.min(H2 - 1.001, (x - 0.5) / 2)), v = Math.max(0, Math.min(H2 - 1.001, (y - 0.5) / 2)), i = u | 0, j = v | 0, fu = u - i, fv = v - j, a = (j * H2 + i) * 3 + k, i1 = Math.min(H2 - 1, i + 1) - i, j1 = (Math.min(H2 - 1, j + 1) - j) * H2;
          below = (up[a] * (1 - fu) + up[a + i1 * 3] * fu) * (1 - fv) + (up[a + j1 * 3] * (1 - fu) + up[a + (i1 + j1) * 3] * fu) * fv;
        }
        r[o * 3 + k] = below * (1 - t) + (w > 0 ? q[o * 4 + k] / w : below) * t;
      }
    }
    up = r;
    if (h === GROUND) break;
  }
  const src = up!, sn = Math.round(Math.sqrt(src.length / 3));
  for (let y = 0; y < GROUND; y++) for (let x = 0; x < GROUND; x++) { const o = (((y * sn) / GROUND) | 0) * sn + (((x * sn) / GROUND) | 0); for (let k = 0; k < 3; k++) ground[(y * GROUND + x) * 4 + k] = src[o * 3 + k]; }
  const groundColors = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) for (let k = 0; k < 4; k++) { const o = (y * 2 * GROUND + x * 2) * 4 + k; groundColors[(y * 64 + x) * 4 + k] = (ground[o] + ground[o + 4] + ground[o + GROUND * 4] + ground[o + GROUND * 4 + 4]) >> 2; }
  // roads and yards are too narrow for a satellite picture; the map knows them, and no grass grows there
  if (cfg.paint && cov && fine) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const o = ((((y + 0.5) * n) / 64) | 0) * n + ((((x + 0.5) * n) / 64) | 0); if (cov.a[o * 4 + 1] > 90 || cov.a[o * 4 + 2] > 90 || cov.b[o * 4] > 90) groundColors.set([132, 127, 120], (y * 64 + x) * 4); }
  develop(ground, geo, n);
  return { mask, ground, groundColors };
}

/** What the ground looks like without the light in the photo: the same steps as in the shader, done once here instead of in every picture. */
function develop(ground: Uint8Array, geo: Uint8Array, n: number) {
  const [sat, gamma, gain] = cfg.grade, [sx, sy, sz] = cfg.photoSun, q = Math.max(1, n / GROUND), [tr, tg, tb] = cfg.tint;
  // powers are slow, and there are six in every pixel: look them up
  const T = 2047 / 2;
  if (tableOf !== gamma) { tableOf = gamma; for (let i = 0; i < 2049; i++) power[i] = Math.pow(i / T, gamma); }
  const raised = (v: number) => { if (v <= 0) return 0; const u = Math.min(v * T, 2047), i = u | 0; return power[i] + (power[i + 1] - power[i]) * (u - i); };
  for (let y = 0; y < GROUND; y++) for (let x = 0; x < GROUND; x++) {
    const o = (y * GROUND + x) * 4;
    let r = LINEAR[ground[o]], g = LINEAR[ground[o + 1]], b = LINEAR[ground[o + 2]], l = r * 0.2126 + g * 0.7152 + b * 0.0722;
    const hi = Math.max(r, g, b), s = (hi - Math.min(r, g, b)) / Math.max(hi, 1e-3), t = Math.min(1, Math.max(0, (s - 0.45) / 0.5)), v = sat + (0.8 - sat) * t * t * (3 - 2 * t);
    let nx = 0, nz = 0;
    for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) { const k = ((y * q + j) * n + x * q + i) * 4; nx += geo[k]; nz += geo[k + 1]; }
    nx = nx / (127 * q * q) - 1; nz = nz / (127 * q * q) - 1;
    const sun = Math.min(1.7, Math.max(0.35, (nx * sx + Math.sqrt(Math.max(0.02, 1 - nx * nx - nz * nz)) * sy + nz * sz) / sy)), f = 1 / (1 + 0.35 * (sun - 1));
    r = raised((l + (r - l) * v) * gain) * f * tr; g = raised((l + (g - l) * v) * gain) * f * tg; b = raised((l + (b - l) * v) * gain) * f * tb;
    l = r * 0.2126 + g * 0.7152 + b * 0.0722;
    // shadows are blue from the sky; the ground itself hardly ever is
    const e = Math.min(1, Math.max(0, (l - 0.05) / 0.11)), dim = 1 - e * e * (3 - 2 * e);
    b += (Math.min(b, 0.82 * Math.max(r, g)) - b) * dim;
    ground[o] = SCREEN[Math.min(4095, (r * 4095 + 0.5) | 0)]; ground[o + 1] = SCREEN[Math.min(4095, (g * 4095 + 0.5) | 0)]; ground[o + 2] = SCREEN[Math.min(4095, (b * 4095 + 0.5) | 0)];
  }
}
const power = new Float32Array(2049);
let tableOf = -1;
/** From linear light, in 4095 steps, to a colour value. */
const SCREEN = Uint8Array.from({ length: 4096 }, (_, i) => { const a = i / 4095; return Math.round((a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055) * 255); });
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });

// ------------------------------------------------------------------ messages

const running = new Map<number, AbortController>();

async function node(m: NodeRequest) {
  const ac = new AbortController();
  running.set(m.id, ac);
  try {
    const [mesh, img, geo, cov, veg] = await Promise.all([
      buildHeights(m), buildImage(m, ac.signal), buildRelief(m), drawCover(m, cfg.relief).catch(() => null),
      cfg.lidar && m.z >= 15 ? vegetation(m.z, m.x, m.y, cfg.relief, ac.signal).catch(() => null) : Promise.resolve(null),
    ]);
    const { mask, ground, groundColors } = strip(m, img.canvas, geo, cov, veg);
    const image = img.canvas ? img.canvas.transferToImageBitmap() : null;
    const msg: FromWorker = { type: 'node', id: m.id, ...mesh, image, colors: img.colors, geo, mask, ground, groundColors };
    const tr: Transferable[] = [mesh.heights.buffer, mesh.surface.buffer, geo.buffer, mask.buffer, ground.buffer, groundColors.buffer];
    if (image) tr.push(image);
    if (img.colors) tr.push(img.colors.buffer);
    ctx.postMessage(msg, tr);
  } catch (e) {
    ctx.postMessage({ type: 'error', id: m.id, message: ac.signal.aborted ? 'cancelled' : String(e) } satisfies FromWorker);
  } finally {
    running.delete(m.id);
  }
}

async function grid(m: GridRequest) {
  const out = await window(m.z, m.x0, m.y0, m.nx, m.ny);
  ctx.postMessage({ type: 'grid', id: m.id, heights: out, nx: m.nx, ny: m.ny } satisfies FromWorker, [out.buffer]);
}

ctx.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') { cfg = m; demCache.clear(); }
  else if (m.type === 'node') void node(m);
  else if (m.type === 'grid') void grid(m).catch((err) => ctx.postMessage({ type: 'error', id: m.id, message: String(err) } satisfies FromWorker));
  else if (m.type === 'cancel') running.get(m.id)?.abort();
};
