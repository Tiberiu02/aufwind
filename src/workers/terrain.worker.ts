/// <reference lib="webworker" />
/**
 * Builds terrain nodes off the main thread: downloads and decodes elevation and imagery,
 * samples heights with exact tile-to-tile continuity, computes normals and finds water.
 */
import { fill } from '../world/sources';
import { paintMap } from './mapPaint';
import type { FromWorker, GridRequest, InitMsg, NodeRequest, ToWorker } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let cfg: InitMsg;
const DEM = 512;

// ------------------------------------------------------------------ elevation tiles

type Dem = Float32Array | null;
const demCache = new Map<string, Promise<Dem>>();
const DEM_KEEP = 56;
let demCanvas: OffscreenCanvasRenderingContext2D | null = null;

async function getBlob(url: string, signal?: AbortSignal): Promise<Blob | null> {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal, mode: 'cors', credentials: 'omit' });
      if (r.ok) return await r.blob();
      if (r.status < 500 && r.status !== 429) return null;
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    if (i >= 3) throw new Error('network');
    await new Promise((f) => setTimeout(f, 350 * 2 ** i));
  }
}

async function decodeDem(blob: Blob): Promise<Float32Array> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  if (!demCanvas) demCanvas = new OffscreenCanvas(DEM, DEM).getContext('2d', { willReadFrequently: true })!;
  demCanvas.globalCompositeOperation = 'copy';
  demCanvas.drawImage(bmp, 0, 0, DEM, DEM);
  bmp.close();
  const px = demCanvas.getImageData(0, 0, DEM, DEM).data;
  const h = new Float32Array(DEM * DEM);
  for (let i = 0, j = 0; i < h.length; i++, j += 4) h[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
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
  if (demCache.size > DEM_KEEP) demCache.delete(demCache.keys().next().value!);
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
 */
async function window(z: number, x0: number, y0: number, w: number, h: number): Promise<Float32Array> {
  const out = new Float32Array(w * h);
  const tx0 = Math.floor(x0 / DEM), ty0 = Math.floor(y0 / DEM), tx1 = Math.floor((x0 + w - 1) / DEM), ty1 = Math.floor((y0 + h - 1) / DEM);
  const jobs: Promise<Dem>[] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push(dem(z, tx, ty).catch(() => null));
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
  if (holes) patch(out, w, h);
  return out;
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

async function buildHeights(m: NodeRequest) {
  const N = cfg.cells;
  // Level at which one elevation pixel is one cell: 512 px tiles, N cells per node.
  const shift = Math.log2(DEM / N);
  const want = m.z - shift;
  const fx = (m.x + 0.5) / 2 ** shift, fy = (m.y + 0.5) / 2 ** shift;
  const l = await demLevel(want, fx, fy);
  const step = 2 ** (l - want); // elevation pixels per cell, <= 1
  const M = N + 3; // one extra ring for normals
  const H = new Float32Array(M * M);
  const gx = m.x * N * step, gy = m.y * N * step; // global pixel position of the node corner

  if (step >= 1) {
    // Vertices sit on pixel corners: average the four pixels around each.
    const W = M + 1;
    const p = await window(l, gx - 2, gy - 2, W, W);
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const k = j * W + i;
      H[j * M + i] = (p[k] + p[k + 1] + p[k + W] + p[k + W + 1]) * 0.25;
    }
  } else {
    // Finer than the data: cubic interpolation keeps slopes smooth.
    const x0 = Math.floor(gx - step - 0.5) - 1, y0 = Math.floor(gy - step - 0.5) - 1;
    const W = Math.ceil((N + 2) * step) + 5;
    const p = await window(l, x0, y0, W, W);
    const tmp = new Float32Array(W * M);
    const wx = new Float32Array(4);
    for (let i = 0; i < M; i++) {
      const u = gx + (i - 1) * step - 0.5 - x0, iu = Math.floor(u);
      cubic(u - iu, wx);
      for (let j = 0; j < W; j++) {
        const k = j * W + iu;
        tmp[j * M + i] = p[k - 1] * wx[0] + p[k] * wx[1] + p[k + 1] * wx[2] + p[k + 2] * wx[3];
      }
    }
    for (let j = 0; j < M; j++) {
      const v = gy + (j - 1) * step - 0.5 - y0, iv = Math.floor(v);
      cubic(v - iv, wx);
      for (let i = 0; i < M; i++) {
        H[j * M + i] = tmp[(iv - 1) * M + i] * wx[0] + tmp[iv * M + i] * wx[1] + tmp[(iv + 1) * M + i] * wx[2] + tmp[(iv + 2) * M + i] * wx[3];
      }
    }
  }

  const V = N + 1;
  const heights = new Float32Array(V * V);
  const surface = new Int8Array(V * V * 4);
  const cell = m.size / N;
  const eps = 0.004 + 0.02 * Math.max(0, 1 - step);
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const k = (j + 1) * M + i + 1, o = j * V + i;
    const h = H[k];
    heights[o] = h;
    if (h < min) min = h;
    if (h > max) max = h;
    const l0 = H[k - 1], r0 = H[k + 1], u0 = H[k - M], d0 = H[k + M];
    const nx = (l0 - r0) / (2 * cell), nz = (u0 - d0) / (2 * cell);
    const q = 127 / Math.sqrt(nx * nx + 1 + nz * nz);
    surface[o * 4] = Math.round(nx * q);
    surface[o * 4 + 1] = Math.round(nz * q);
    // Lakes and the sea are perfectly level in the elevation data; land almost never is.
    const flat = Math.abs(l0 - h) < eps && Math.abs(r0 - h) < eps && Math.abs(u0 - h) < eps && Math.abs(d0 - h) < eps;
    surface[o * 4 + 2] = flat || h < -0.4 ? 127 : 0;
    surface[o * 4 + 3] = h < 0.35 ? 127 : 0; // the sea; none of the sites has land this low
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

async function buildImage(m: NodeRequest, signal: AbortSignal) {
  // A 512 px node picture is four 256 px map tiles, one level deeper.
  const cv = new OffscreenCanvas(IMG, IMG);
  const g = cv.getContext('2d', { alpha: false })!;
  g.imageSmoothingQuality = 'high';
  const z = m.z + 1;
  let any = false;
  if (z <= cfg.imageryMax) {
    await Promise.all([0, 1, 2, 3].map(async (q) => {
      const x = m.x * 2 + (q & 1), y = m.y * 2 + (q >> 1);
      const ok = await drawTile(g, z, x, y, (q & 1) * 256, (q >> 1) * 256, 256, signal);
      any ||= ok;
    }));
  } else {
    any = await drawTile(g, z - 1, m.x, m.y, 0, 0, IMG, signal);
  }
  if (!any) return { image: null, colors: null };
  if (cfg.paint) await paintMap(g, m.z, m.x, m.y, IMG, m.size);
  if (!thumb) {
    thumb = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true })!;
    thumb.imageSmoothingQuality = 'medium';
  }
  thumb.drawImage(cv, 0, 0, 64, 64);
  const colors = new Uint8Array(thumb.getImageData(0, 0, 64, 64).data.buffer);
  return { image: cv.transferToImageBitmap(), colors };
}

/** Draws a map tile; if it does not exist, the matching part of the closest coarser one. */
async function drawTile(g: OffscreenCanvasRenderingContext2D, z: number, x: number, y: number, dx: number, dy: number, ds: number, signal: AbortSignal): Promise<boolean> {
  for (let up = 0; up < 6; up++) {
    const zz = z - up;
    if (zz < 1) return false;
    if (zz > cfg.imageryMax) continue;
    const blob = await getBlob(fill(cfg.imageryUrl, zz, x >> up, y >> up), signal);
    if (!blob || blob.size < 100) continue;
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    } catch {
      continue;
    }
    const f = 2 ** up, s = bmp.width / f;
    g.drawImage(bmp, (x % f) * s, (y % f) * s, s, s, dx, dy, ds, ds);
    bmp.close();
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ messages

const running = new Map<number, AbortController>();

async function node(m: NodeRequest) {
  const ac = new AbortController();
  running.set(m.id, ac);
  try {
    const [geo, img] = await Promise.all([buildHeights(m), buildImage(m, ac.signal)]);
    const msg: FromWorker = { type: 'node', id: m.id, ...geo, ...img };
    const tr: Transferable[] = [geo.heights.buffer, geo.surface.buffer];
    if (img.image) tr.push(img.image);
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
