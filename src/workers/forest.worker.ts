/// <reference lib="webworker" />
/**
 * Finds the trees of one map tile (level 16, about 420 m in the Alps).
 *
 * In Switzerland the national forest inventory publishes vegetation heights from laser scans at
 * half a metre. Every top in that relief becomes a tree of the measured height, and a second map
 * says whether conifers or broadleaves grow there. Elsewhere the aerial photo has to do: crowns are
 * the bright spots inside mapped woods, and single trees are dark green blobs on lighter ground.
 */
import { blobOf, download } from '../core/net';
import { clamp, hash2, lerp, smoothstep } from '../core/math';
import { fill } from '../world/sources';
import { FLORA_SPECIES, FOREST_SPLIT } from './layout';
import { HALF, LIDAR, SCALE, heights } from './lidar';
import { unveil } from './veil';

export interface ForestRequest {
  id: number;
  x: number;
  y: number;
  /** Metres on the ground along one side. */
  size: number;
  photoUrl: string;
  photoMax: number;
  /** Measured vegetation heights are available. */
  lidar: boolean;
  /** Ten-metre satellite pictures show no single trees. */
  coarse: boolean;
  flora: 'alpine' | 'mixed' | 'pine' | 'tropical' | 'shrub';
  /** Dry inner valleys grow larch near the tree line. */
  larch: number;
  /** Map cover of this tile, `coverN` cells a side, codes as in vector.worker. */
  cover: Uint8Array;
  coverN: number;
  /** Ground height at the four corners: NW, NE, SW, SE. */
  alt: [number, number, number, number];
  /** Share of trees kept, for slow devices. */
  density: number;
  /** Colour balance of the photo, linear, and the haze to take away. */
  tint: [number, number, number];
  veil?: [number, number, number];
  /** Pieces of road: x, z, x, z from the north-west corner and half the width, m. */
  roads: Float32Array;
  /** Outlines of houses: number of corners, then x, z of each. */
  houses: Float32Array;
}

export interface ForestReply {
  id: number;
  ok: boolean;
  /** x, 0, z (metres from the NW corner), height; sorted by chunk. */
  pos: Float32Array;
  /** Colour (square root of the factor / 2), random. */
  tint: Uint8Array;
  /** Width / 2, closeness of the stand, species, 0. */
  more: Uint8Array;
  /** First tree of each chunk, plus the total. */
  start: Uint32Array;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const N = 512;
const MIX = 'https://wmts.geo.admin.ch/1.0.0/ch.bafu.landesforstinventar-waldmischungsgrad/default/current/3857/{z}/{x}/{y}.png';
const WOOD = 1, WATER = 5, ICE = 4, ROCK = 3;

const blob = (url: string) => download(url, blobOf, undefined, 3).catch((e) => { if (!navigator.onLine) throw e; return null; });

/** The part of the world covered by this tile, drawn from map tiles `dz` levels deeper. */
async function picture(url: string, x: number, y: number, dz: number, size: number, smooth: boolean, veil?: readonly number[]): Promise<Uint8ClampedArray | null> {
  const k = 2 ** Math.max(0, dz), cv = new OffscreenCanvas(size, size), g = cv.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = smooth;
  let any = false;
  const jobs: Promise<void>[] = [], used: ImageBitmap[] = [];
  if (dz >= 0) {
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) jobs.push((async () => {
      const b = await blob(fill(url, 16 + dz, x * k + i, y * k + j));
      if (!b || b.size < 60) return;
      const m = await createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      g.drawImage(m, (i * size) / k, (j * size) / k, size / k, size / k);
      used.push(m);
      any = true;
    })().catch((e) => { if (!navigator.onLine) throw e; }));
  } else {
    const f = 2 ** -dz;
    jobs.push((async () => {
      const b = await blob(fill(url, 16 + dz, Math.floor(x / f), Math.floor(y / f)));
      if (!b || b.size < 60) return;
      const m = await createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), s = m.width / f;
      g.drawImage(m, (x % f) * s, (y % f) * s, s, s, 0, 0, size, size);
      used.push(m);
      any = true;
    })().catch((e) => { if (!navigator.onLine) throw e; }));
  }
  await Promise.all(jobs);
  if (veil && any) unveil(g, size, veil);
  const px = any ? g.getImageData(0, 0, size, size).data : null;
  for (const m of used) m.close();
  return px;
}

/** Small Gaussian blur in place, `n` passes of [1 2 1]. */
function blur(a: Float32Array, n: number) {
  const t = new Float32Array(a.length);
  for (let p = 0; p < n; p++) {
    for (let y = 0; y < N; y++) {
      const from = y * N, to = from + N - 1;
      let l = a[from], m = l;
      for (let o = from; o < to; o++) { const r = a[o + 1]; t[o] = (l + 2 * m + r) * 0.25; l = m; m = r; }
      t[to] = (l + 3 * m) * 0.25;
    }
    for (let y = 0; y < N; y++) {
      const up = y ? -N : 0, down = y < N - 1 ? N : 0;
      for (let o = y * N, to = o + N; o < to; o++) a[o] = (t[o + up] + 2 * t[o] + t[o + down]) * 0.25;
    }
  }
}

/** Soft noise over the whole map, 0 to 1; `cell` in pixels of a tile. */
function drift(m: ForestRequest, x: number, y: number, cell: number, s: number) {
  const u = (m.x * N + x) / cell, v = (m.y * N + y) / cell, a = Math.floor(u), b = Math.floor(v), f = u - a, g = v - b, p = f * f * (3 - 2 * f), q = g * g * (3 - 2 * g);
  return lerp(lerp(hash2(a, b, s), hash2(a + 1, b, s), p), lerp(hash2(a, b + 1, s), hash2(a + 1, b + 1, s), p), q);
}

interface Tree { x: number; y: number; h: number; r: number; wood: boolean }

/** Tops of a relief: pixels higher than everything within a distance that grows with height. */
function tops(rel: Float32Array, height: (o: number) => number, reach: (h: number) => number, floor: number): Tree[] {
  const out: Tree[] = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const o = y * N + x, v = rel[o];
    if (!(v > floor)) continue;
    if ((x && rel[o - 1] > v) || (x < N - 1 && rel[o + 1] >= v) || (y && rel[o - N] > v) || (y < N - 1 && rel[o + N] >= v)) continue;
    const h = height(o), r = reach(h), k = Math.ceil(r), rr = r * r;
    let top = true;
    for (let j = Math.max(0, y - k); top && j <= Math.min(N - 1, y + k); j++) for (let i = Math.max(0, x - k); i <= Math.min(N - 1, x + k); i++) {
      if ((i - x) ** 2 + (j - y) ** 2 > rr) continue;
      const q = j * N + i;
      if (rel[q] > v || (rel[q] === v && q < o)) { top = false; break; }
    }
    if (top) out.push({ x, y, h, r: 0, wood: false });
  }
  return out;
}

const dryLand = (m: ForestRequest) => m.flora === 'shrub';

async function plant(m: ForestRequest): Promise<ForestReply> {
  const mpp = m.size / N, seed = (m.x * 7349 + m.y * 9151) | 0;
  const names = FLORA_SPECIES[m.flora] as readonly string[], sp = (n: string) => Math.max(0, names.indexOf(n));
  const [photo, laser, mix] = await Promise.all([
    picture(m.photoUrl, m.x, m.y, Math.min(1, m.photoMax - 16), N, true, m.veil),
    m.lidar ? picture(LIDAR, m.x, m.y, 1, N, false) : Promise.resolve(null),
    m.lidar ? picture(MIX, m.x, m.y, -1, 64, false) : Promise.resolve(null),
  ]);
  const cover = (x: number, y: number) => m.cover[Math.min(m.coverN - 1, (y * m.coverN / N) | 0) * m.coverN + Math.min(m.coverN - 1, (x * m.coverN / N) | 0)];
  const altitude = (x: number, y: number) => lerp(lerp(m.alt[0], m.alt[1], x / N), lerp(m.alt[2], m.alt[3], x / N), y / N);
  const lum = new Float32Array(N * N).fill(90);
  if (photo) for (let o = 0; o < lum.length; o++) lum[o] = photo[o * 4] * 0.3 + photo[o * 4 + 1] * 0.59 + photo[o * 4 + 2] * 0.11;
  let trees: Tree[] = [];
  const H = new Float32Array(N * N);

  if (laser) {
    // ---- measured heights
    const T = heights();
    for (let o = 0; o < H.length; o++) H[o] = laser[o * 4 + 3] < 128 ? 0 : T[((laser[o * 4] >> 3) << 10) | ((laser[o * 4 + 1] >> 3) << 5) | (laser[o * 4 + 2] >> 3)] * 0.2;
    const rel = H.slice();
    blur(rel, 1);
    const l2 = lum.slice();
    blur(l2, 1);
    // Inside one height class the scan is flat; there the photo's bright crowns mark the trees.
    for (let o = 0; o < rel.length; o++) rel[o] += l2[o] * 0.012 + hash2(o, seed) * 0.05;
    trees = tops(rel, (o) => H[o], (h) => (h < 5 ? 2.6 : 1.05 + 0.062 * h) / mpp, 2.6);
    trees = trees.filter((t) => {
      if (t.h < 2.4) return false;
      if (t.h < 5 && hash2(t.x, t.y, seed) > 0.6) return false;
      let k = 0;
      while (k + 1 < SCALE.length && SCALE[k + 1][3] <= t.h + 0.6) k++;
      t.h = Math.max(1.6, t.h + (hash2(t.y, t.x, seed + 1) * 2 - 0.75) * HALF[k]);
      // crown radius: where the relief has fallen to under half
      let sum = 0;
      const lim = t.h * 0.45, far = Math.ceil((1 + t.h * 0.22) / mpp);
      for (let a = 0; a < 8; a++) {
        const c = Math.cos(a * 0.7854), s = Math.sin(a * 0.7854);
        let q = 1;
        for (; q < far; q++) { const i = Math.round(t.x + c * q), j = Math.round(t.y + s * q); if (i < 0 || j < 0 || i >= N || j >= N || H[j * N + i] < lim) break; }
        sum += q;
      }
      t.r = (sum / 8) * mpp;
      t.wood = true;
      return true;
    });
  } else {
    // ---- from the photo and the map
    const wood = new Uint8Array(N * N), brush = new Uint8Array(N * N), rel = new Float32Array(N * N), mean = lum.slice();
    blur(mean, 24);
    const f = lum.slice();
    blur(f, 2);
    const [tr, tg, tb] = m.tint.map((v) => v ** 0.45), dry = dryLand(m), step = (0.6 * N) / m.coverN;
    // the map's cells are some fifteen metres wide, and a satellite picture does not show the shore in between
    const shore = (x: number, y: number) => m.coarse && (cover(Math.max(0, x - step), y) === WATER || cover(Math.min(N - 1, x + step), y) === WATER || cover(x, Math.max(0, y - step)) === WATER || cover(x, Math.min(N - 1, y + step)) === WATER);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const o = y * N + x, cv = cover(x, y);
      if (cv === WATER || cv === ICE || (cv === ROCK && !dry) || shore(x, y)) continue;
      const w = cv === WOOD;
      if (m.coarse || !photo) {
        if (w) { wood[o] = 1; rel[o] = 10 + hash2(x >> 2, y >> 2, seed) * 4; }
        else if (photo && photo[o * 4 + 1] > photo[o * 4] * 1.05 && lum[o] < 62) rel[o] = 4 + hash2(x >> 2, y >> 2, seed);
        continue;
      }
      const r = photo[o * 4] * tr, g = photo[o * 4 + 1] * tg, b = photo[o * 4 + 2] * tb, green = g > r * 0.99 && g > b * 1.04;
      if (w) { if (lum[o] < 122 && (green || lum[o] < 78)) { wood[o] = 1; rel[o] = 10 + f[o] * 0.05; } }
      else if (m.flora === 'tropical' && g > r * 0.98 && lum[o] < 110 && hash2(x >> 2, y >> 2, seed + 21) < 0.4) { rel[o] = 2 + hash2(x >> 1, y >> 1, seed) * 1.4; brush[o] = 1; }
      else if (dry) { if (lum[o] < 88 && g > b) rel[o] = 4 + (mean[o] - f[o]) * 0.05; }
      else if (green && f[o] < mean[o] * 0.8 && f[o] < 84) rel[o] = 5 + (mean[o] - f[o]) * 0.06;
    }
    for (let o = 0; o < rel.length; o++) if (rel[o]) rel[o] += hash2(o, seed) * 0.04;
    const alt = altitude(N / 2, N / 2), line = m.flora === 'alpine' ? smoothstep(2050, 1350, alt) : smoothstep(2300, 1500, alt);
    const tall = m.flora === 'tropical' ? 14 : dry ? 2 : m.flora === 'pine' ? 14 : lerp(7, 21, line);
    trees = tops(rel, (o) => (brush[o] ? 2.1 : wood[o] ? tall : dry ? 1.6 : tall * 0.62), (h) => (dry ? 1.9 : 1) * (1.3 + 0.085 * h) / mpp, 1);
    trees = trees.filter((t) => {
      const w = !!wood[t.y * N + t.x], q = hash2(t.x, t.y, seed);
      if (dry && q > 0.75) return false;
      if (brush[t.y * N + t.x] && q > 0.62) return false;
      t.wood = w;
      t.h *= 0.7 + 0.6 * hash2(t.y, t.x, seed + 1);
      // stands of different age, and single giants above the rest
      if (m.coarse) t.h *= (0.72 + 0.5 * drift(m, t.x, t.y, 70 / mpp, 31)) * (w && hash2(t.x, t.y, seed + 3) < 0.045 ? 1.4 : 1);
      t.r = w ? 0.9 + t.h * 0.13 : 0.8 + t.h * 0.2;
      return true;
    });
  }
  if (m.roads.length || m.houses.length) {
    // nothing grows on the roads and in houses; where trees were measured, only trunks that would stand in the way are left out
    const g = new OffscreenCanvas(N, N).getContext('2d', { willReadFrequently: true })!, R = m.roads;
    g.lineCap = 'round';
    for (let k = 0; k < R.length; k += 5) { g.lineWidth = (2 * (R[k + 4] + (laser ? 0.4 : dryLand(m) ? 0.8 : 2))) / mpp; g.beginPath(); g.moveTo(R[k] / mpp, R[k + 1] / mpp); g.lineTo(R[k + 2] / mpp, R[k + 3] / mpp); g.stroke(); }
    g.lineWidth = 2.4 / mpp;
    for (let k = 0, H = m.houses; k < H.length; k += 1 + H[k] * 2) { g.beginPath(); for (let i = 0; i < H[k]; i++) g.lineTo(H[k + 1 + i * 2] / mpp, H[k + 2 + i * 2] / mpp); g.closePath(); g.fill(); g.stroke(); }
    const on = g.getImageData(0, 0, N, N).data;
    trees = trees.filter((t) => on[(t.y * N + t.x) * 4 + 3] < 128);
  }
  if (m.density < 1) trees = trees.filter((t) => hash2(t.x, t.y, seed + 9) < m.density);

  // ---- species and colour, sorted into chunks in random order so that any prefix is an even sample
  const chunk = (t: Tree) => Math.min(FOREST_SPLIT - 1, ((t.y * FOREST_SPLIT) / N) | 0) * FOREST_SPLIT + Math.min(FOREST_SPLIT - 1, ((t.x * FOREST_SPLIT) / N) | 0);
  // Each tree's random number also decides how far away it is still drawn, see the tree shader.
  const dice = (t: Tree) => (hash2(t.x, t.y, seed + 5) * 255) | 0;
  const key = new Map(trees.map((t) => [t, chunk(t) + (((dice(t) / 255) * 7.13) % 1) * 0.999]));
  trees.sort((a, b) => key.get(a)! - key.get(b)!);
  const pos = new Float32Array(trees.length * 4), tint = new Uint8Array(trees.length * 4), more = new Uint8Array(trees.length * 4), start = new Uint32Array(FOREST_SPLIT ** 2 + 1);
  trees.forEach((t, i) => {
    const q = hash2(t.x * 3 + 1, t.y * 5 + 2, seed), q2 = hash2(t.y * 7 + 3, t.x * 3 + 5, seed), alt = altitude(t.x, t.y);
    // the sunny side of the crown in the photo
    let r = 0, g = 0, b = 0, w = 0;
    if (photo && !m.coarse) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
      const o = clamp(t.y + j, 0, N - 1) * N + clamp(t.x + k, 0, N - 1), l = lum[o] * lum[o] * lum[o];
      r += photo[o * 4] * l; g += photo[o * 4 + 1] * l; b += photo[o * 4 + 2] * l; w += l;
    }
    if (w > 0) { r *= m.tint[0] ** 0.45 / w; g *= m.tint[1] ** 0.45 / w; b *= m.tint[2] ** 0.45 / w; } else {
      r = 74; g = 84; b = 56;
      if (m.coarse) {
        // a satellite does not see single crowns: stands lean to yellow or blue, and some trees flower, fruit or shed
        const lush = drift(m, t.x, t.y, 150 / mpp, 7) * 0.6 + drift(m, t.x, t.y, 38 / mpp, 8) * 0.4 - 0.5, odd = hash2(t.x, t.y, seed + 11), own = hash2(t.y, t.x, seed + 12) - 0.5, light = Math.exp(0.7 * lush + 0.65 * own);
        const warm = 0.35 * lush + 0.4 * (hash2(t.x, t.y, seed + 13) - 0.5);
        r *= light * (1 + 0.55 * warm); g *= light * (1 + 0.12 * warm); b *= light * (1 - 0.5 * warm);
        if (odd < 0.05) { r *= 1.5; g *= 1.4; b *= 0.9; } else if (odd < 0.085) { r *= 1.45; g *= 0.95; b *= 0.8; }
      }
    }
    let broad: number;
    if (mix) {
      const o = (Math.min(63, (t.y / 8) | 0) * 64 + Math.min(63, (t.x / 8) | 0)) * 4;
      // from blue (needles) to green (leaves); empty outside woods
      broad = mix[o + 3] > 100 ? clamp(1 - mix[o + 2] / 100, 0, 1) : clamp((g - 84) / 40, 0.1, 0.9) * smoothstep(1650, 1100, alt);
    } else broad = m.flora === 'alpine' ? lerp(0.75, 0.04, smoothstep(700, 1500, alt)) * (t.wood ? 0.8 : 1.2) : lerp(0.8, 0.15, smoothstep(500, 1400, alt));
    let name: string;
    if (m.flora === 'alpine' || m.flora === 'mixed') {
      if (t.h < 3.2) name = broad > 0.35 || q > 0.5 ? 'shrub' : 'spruce';
      else if (q < broad) name = q2 < 0.55 ? 'beech' : 'maple';
      else name = m.flora === 'alpine' && q2 < m.larch * smoothstep(1350, 1950, alt) ? 'larch' : 'spruce';
    } else if (m.flora === 'pine') name = t.h < 3 ? 'shrub' : 'pine';
    else if (m.flora === 'tropical') name = t.h < 3 ? 'shrub' : q < 0.12 * smoothstep(160, 40, alt) ? 'palm' : 'tropic';
    else name = t.h > 3.5 ? 'pine' : 'shrub';
    const s = sp(name), model = { spruce: 0.19, larch: 0.2, pine: 0.33, beech: 0.44, maple: 0.38, tropic: 0.54, palm: 0.38, shrub: 0.9 }[name] ?? 0.3;
    const wide = name === 'palm' ? 1 : clamp(t.r / (model * t.h), name === 'shrub' ? 0.8 : 0.72, name === 'spruce' || name === 'larch' ? 1.35 : 1.15);
    pos.set([(t.x + 0.5) * mpp, 0, (t.y + 0.5) * mpp, t.h], i * 4);
    // how this crown differs from an average one of its kind
    const ref = name === 'spruce' || name === 'pine' ? [70, 80, 56] : name === 'larch' ? [92, 100, 66] : [92, 108, 66];
    const f = (c: number, k: number) => clamp(Math.pow((c + 6) / (ref[k] + 6), 1.05) * (0.86 + 0.28 * q2), 0.55, 1.9);
    tint.set([Math.sqrt(f(r, 0) / 4) * 255, Math.sqrt(f(g, 1) / 4) * 255, Math.sqrt(f(b, 2) / 4) * 255, dice(t)], i * 4);
    more.set([clamp(wide * 127.5, 0, 255), t.wood ? 200 : 40, s, 0], i * 4);
  });
  let c = 0;
  for (let i = 0; i < trees.length; i++) { const k = chunk(trees[i]); while (c <= k) start[c++] = i; }
  while (c <= FOREST_SPLIT ** 2) start[c++] = trees.length;
  return { id: m.id, ok: true, pos, tint, more, start };
}

ctx.onmessage = async (e: MessageEvent<ForestRequest>) => {
  let r: ForestReply;
  try {
    r = await plant(e.data);
  } catch {
    r = { id: e.data.id, ok: false, pos: new Float32Array(0), tint: new Uint8Array(0), more: new Uint8Array(0), start: new Uint32Array(FOREST_SPLIT ** 2 + 1) };
  }
  ctx.postMessage(r, [r.pos.buffer, r.tint.buffer, r.more.buffer, r.start.buffer]);
};
