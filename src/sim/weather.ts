/**
 * The moving air. Combines the large-scale wind, its deflection by the real terrain (ridge
 * lift, lee sink, crest speed-up), shelter and rotor behind ridges, valley and slope winds
 * driven by the sun, thermals with a life cycle that lean and drift with the wind, and
 * turbulence. The same model moves the player, the other pilots, the clouds and the windsocks.
 */
import { DEG, airDensity, clamp, clamp01, damp, lerp, noise3, rng, smoothstep } from '../core/math';
import { FIELDS, LEVELS, analyse, solveFlow, type TerrainMaps } from './flow';
import type { WeatherJob, WeatherReply } from '../workers/weather.worker';

export interface Conditions {
  /** Direction the wind comes from, degrees. */
  windDir: number;
  /** km/h at ridge height. */
  windSpeed: number;
  /** 0 = none, 1 = a good summer day, 1.5 = rough. */
  thermals: number;
  /** Cloud base, metres above sea level. */
  base: number;
  /** Local solar time, hours. */
  time: number;
  dayOfYear: number;
  /** Extra roughness, 1 = normal. */
  turbulence: number;
  clouds: boolean;
  /** Top of a sea of fog, metres above sea level. */
  fog?: number;
}

export interface Thermal {
  x: number;
  z: number;
  /** Ground height at the source. */
  ground: number;
  /** Peak core strength in m/s at full activity. */
  strength: number;
  radius: number;
  period: number;
  offset: number;
  duty: number;
  /** Updated every tick. */
  active: number;
  /** Cloud development, 0..1. */
  cloud: number;
  top: number;
  seed: number;
}

export interface HeightSource {
  heightAt(x: number, z: number): number;
}

class FlowField {
  fields: Float32Array | null = null;
  constructor(readonly n: number, readonly cell: number, readonly ox: number, readonly oz: number, readonly heights: Float32Array) {}

  private index(x: number, z: number) {
    const u = (x - this.ox) / this.cell, v = (z - this.oz) / this.cell;
    if (u < 0 || v < 0 || u >= this.n - 1 || v >= this.n - 1) return -1;
    const i = u | 0, j = v | 0;
    this.fu = u - i; this.fv = v - j;
    return j * this.n + i;
  }
  private fu = 0;
  private fv = 0;

  inside(x: number, z: number, margin = 0) {
    const e = this.n * this.cell;
    return x > this.ox + margin && z > this.oz + margin && x < this.ox + e - margin && z < this.oz + e - margin;
  }

  height(x: number, z: number): number {
    const o = this.index(x, z);
    if (o < 0) return NaN;
    return this.bil(this.heights, o);
  }

  bil(a: Float32Array, o: number, base = 0) {
    const n = this.n, fu = this.fu, fv = this.fv, k = base + o;
    return (a[k] * (1 - fu) + a[k + 1] * fu) * (1 - fv) + (a[k + n] * (1 - fu) + a[k + n + 1] * fu) * fv;
  }

  /** Interpolate any map stored on this grid. */
  map(a: Float32Array, x: number, z: number, fallback: number) {
    const o = this.index(x, z);
    return o < 0 ? fallback : this.bil(a, o);
  }

  /** Adds the disturbance for base wind (ux, uz) to `out` = [x, y, z]. */
  add(x: number, z: number, agl: number, ux: number, uz: number, out: Float64Array) {
    const f = this.fields;
    if (!f) return;
    const o = this.index(x, z);
    if (o < 0) return;
    let l = 0;
    while (l < LEVELS.length - 2 && agl >= LEVELS[l + 1]) l++;
    const t = clamp01((agl - LEVELS[l]) / (LEVELS[l + 1] - LEVELS[l]));
    const N = this.n * this.n;
    const a = l * FIELDS * N, b = a + FIELDS * N;
    const g = (c: number) => this.bil(f, o, a + c * N) * (1 - t) + this.bil(f, o, b + c * N) * t;
    out[1] += ux * g(0) + uz * g(1);
    const uv = g(3);
    out[0] += ux * g(2) + uz * uv;
    out[2] += ux * uv + uz * g(4);
  }
}

export interface WeatherSetup {
  terrain: HeightSource & { requestGrid(z: number, x0: number, y0: number, nx: number, ny: number): Promise<Float32Array> };
  geo: { tileSize(z: number): number; tileOrigin(z: number, x: number, y: number): { x: number; z: number }; tileAt(z: number, x: number, zz: number): { x: number; y: number } };
  conditions: Conditions;
  sun: [number, number, number];
  /** Centre of the big grid. */
  centre: { x: number; z: number };
  /** Coastal sites have no valley shelter. */
  coastal: boolean;
  valleyWind: number;
  /** South of the equator. */
  south?: boolean;
  /** Snow lies above this height, m. */
  snowLine?: number;
  /** Take-off position; a dependable thermal is placed on the slope below it. */
  launch?: { x: number; z: number; heading: number };
  /** Known trigger points, always working. */
  hotspots: { x: number; z: number; strength: number }[];
  /** Average ground colour, sRGB 0..255. */
  colorAt(x: number, z: number, out: [number, number, number]): boolean;
  seed: number;
}

const tmp3 = new Float64Array(3);

/** 1 on the lower half of slopes that are worth the name, 0 near their tops and on flat land. `k` is a block of cells, about 900 m. */
function depthMap(h: Float32Array, n: number, k: number): Float32Array {
  const m = Math.ceil(n / k), lo = new Float32Array(m * m).fill(1e9), hi = new Float32Array(m * m).fill(-1e9), out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const b = ((j / k) | 0) * m + ((i / k) | 0), v = h[j * n + i]; if (v < lo[b]) lo[b] = v; if (v > hi[b]) hi[b] = v; }
  for (let bj = 0; bj < m; bj++) for (let bi = 0; bi < m; bi++) {
    let a = 1e9, z = -1e9;
    for (let j = Math.max(0, bj - 2); j <= Math.min(m - 1, bj + 2); j++) for (let i = Math.max(0, bi - 2); i <= Math.min(m - 1, bi + 2); i++) { a = Math.min(a, lo[j * m + i]); z = Math.max(z, hi[j * m + i]); }
    if (z - a < 350) continue;
    for (let j = bj * k; j < Math.min(n, (bj + 1) * k); j++) for (let i = bi * k; i < Math.min(n, (bi + 1) * k); i++) { const f = (h[j * n + i] - a) / (z - a); out[j * n + i] = smoothstep(0.02, 0.14, f) * (1 - smoothstep(0.36, 0.5, f)); }
  }
  return out;
}

/** Keeps the highest cell of a map at hand while parts of it are lowered; the first one in reading order when several are equal. */
class Peaks {
  private readonly m: number;
  private readonly at: Int32Array;
  private readonly top: Float64Array;
  constructor(private readonly n: number, private readonly value: (o: number) => number) {
    this.m = Math.ceil(n / 16);
    this.at = new Int32Array(this.m * this.m);
    this.top = new Float64Array(this.m * this.m);
    this.update(0, 0, n - 1, n - 1);
  }
  update(i0: number, j0: number, i1: number, j1: number) {
    const { n, m, value } = this;
    for (let bj = j0 >> 4; bj <= j1 >> 4; bj++) for (let bi = i0 >> 4; bi <= i1 >> 4; bi++) {
      let w = 0, at = -1;
      for (let j = bj * 16; j < Math.min(n, bj * 16 + 16); j++) for (let o = j * n + bi * 16, e = Math.min(j * n + n, o + 16); o < e; o++) { const v = value(o); if (v > w) { w = v; at = o; } }
      this.top[bj * m + bi] = w; this.at[bj * m + bi] = at;
    }
  }
  /** Index of the highest cell, -1 if nothing is above 0. */
  best() {
    let w = 0, at = -1;
    for (let b = 0; b < this.at.length; b++) if (this.top[b] > w || (this.top[b] === w && w > 0 && this.at[b] < at)) { w = this.top[b]; at = this.at[b]; }
    return at;
  }
}

export class Weather {
  readonly cond: Conditions;
  t = 0;
  thermals: Thermal[] = [];
  private coarse: FlowField | null = null;
  private fine: FlowField | null = null;
  private maps: TerrainMaps | null = null;
  private readonly worker: Worker | null;
  private readonly waits = new Map<number, (r: WeatherReply) => void>();
  private nextId = 1;
  private solvingFine = false;
  /** Base wind right now, with slow gusts and shifts. */
  private ux = 0;
  private uz = 0;
  /** How far the wind has carried the eddies along, m. */
  private readonly drift = { x: 0, z: 0 };
  /** The same without gusts; thermals and their clouds lean with this. */
  private readonly mean: { x: number; z: number };
  /** Thermals close to the player. */
  private near: Thermal[] = [];
  private nearTimer = 0;
  /** Shelter behind terrain at the player's position, and what it is heading for: looked up four times a second, eased in between. */
  private shelter = 0;
  private rotor = 0;
  private readonly lee = { shelter: 0, rotor: 0 };
  /** Level of roughness at the player, m/s, for the interface and sound. */
  roughness = 0;
  ready = false;

  constructor(private readonly s: WeatherSetup, useWorker = true) {
    this.cond = s.conditions;
    const d = this.cond.windDir * DEG, v = this.cond.windSpeed / 3.6;
    this.mean = { x: -Math.sin(d) * v, z: Math.cos(d) * v };
    this.worker = useWorker ? new Worker(new URL('../workers/weather.worker.ts', import.meta.url), { type: 'module' }) : null;
    if (this.worker) {
      this.worker.onmessage = (e: MessageEvent<WeatherReply>) => {
        this.waits.get(e.data.id)?.(e.data);
        this.waits.delete(e.data.id);
      };
    }
    this.gust(0);
  }

  // ------------------------------------------------------------------ set-up

  private solve(heights: Float32Array, n: number, cell: number, maps: boolean): Promise<{ fields: Float32Array; maps: TerrainMaps | null }> {
    if (!this.worker) return Promise.resolve({ fields: solveFlow(heights, n, cell), maps: maps ? analyse(heights, n, cell) : null });
    const id = this.nextId++;
    return new Promise((res) => {
      this.waits.set(id, (r) => r.type === 'flow' && res(r));
      this.worker!.postMessage({ type: 'flow', id, heights, n, cell, maps } satisfies WeatherJob);
    });
  }

  private levelFor(metres: number) {
    let z = 5;
    while (this.s.geo.tileSize(z) / 512 > metres * 1.3 && z < 13) z++;
    return z;
  }

  private async loadField(metres: number, n: number, cx: number, cz: number) {
    const { geo, terrain } = this.s;
    const z = this.levelFor(metres), cell = geo.tileSize(z) / 512;
    const c = geo.tileAt(z, cx, cz);
    const x0 = Math.round(c.x * 512) - n / 2, y0 = Math.round(c.y * 512) - n / 2;
    const h = await terrain.requestGrid(z, x0, y0, n, n);
    const o = geo.tileOrigin(z, 0, 0);
    // pixel centres
    return new FlowField(n, cell, o.x + (x0 + 0.5) * cell, o.z + (y0 + 0.5) * cell, h);
  }

  /**
   * Load the terrain grids, solve the flow and place the thermals.
   * @param land when the colours of the ground are known, which decide where thermals rise
   */
  async init(land?: Promise<void>) {
    const { centre } = this.s;
    const c = await this.loadField(100, 256, centre.x, centre.z);
    this.coarse = c;
    const r = await this.solve(c.heights, c.n, c.cell, true);
    c.fields = r.fields;
    this.maps = r.maps;
    await land;
    await this.placeThermals();
    this.tickThermals(0);
    this.ready = true;
  }

  private moving = false;
  /**
   * Move the big grid after a long flight. Thermals that are already there stay as they are, new
   * ones appear in the part that was not covered before. Resolves to true once it has happened.
   */
  async recentre(x: number, z: number): Promise<boolean> {
    if (this.moving || !this.ready) return false;
    this.moving = true;
    try {
      const c = await this.loadField(100, 256, x, z);
      const r = await this.solve(c.heights, c.n, c.cell, true);
      c.fields = r.fields;
      this.coarse = c;
      this.maps = r.maps;
      await this.placeThermals(this.thermals.filter((t) => c.inside(t.x, t.z, 600)));
      this.tickThermals(0);
      this.nearTimer = 0;
      return true;
    } catch {
      return false;
    } finally {
      this.moving = false;
    }
  }

  get coarseField() {
    return this.coarse;
  }

  /** Keep a detailed solution around the player; it only carries what the coarse grid misses. */
  private async refine(x: number, z: number) {
    if (this.solvingFine || !this.coarse) return;
    this.solvingFine = true;
    try {
      const f = await this.loadField(25, 256, x, z);
      const c = this.coarse, n = f.n, d = new Float32Array(n * n);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const o = j * n + i, hc = c.height(f.ox + i * f.cell, f.oz + j * f.cell);
        d[o] = hc === hc ? f.heights[o] - hc : 0;
      }
      f.fields = (await this.solve(d, n, f.cell, false)).fields;
      this.fine = f;
    } finally {
      this.solvingFine = false;
    }
  }

  /** Looks at every place in the country, a few milliseconds at a time, so that flying never stutters. */
  private async placeThermals(keep: Thermal[] = []) {
    const c = this.coarse!, n = c.n, s = this.s, k = this.cond.thermals, list: Thermal[] = [];
    if (k <= 0.01) { this.thermals = list; return; }
    let since = performance.now();
    const rest = async () => { if (performance.now() - since > (this.ready ? 2.5 : 10)) { await new Promise((r) => setTimeout(r, 0)); since = performance.now(); } };
    const R = rng(s.seed + (keep.length ? Math.round(c.ox + c.oz * 3) : 0)), h = c.heights, cell = c.cell;
    const pot = new Float32Array(n * n);
    const rgb: [number, number, number] = [0, 0, 0];
    const tp = Math.max(2, Math.round(550 / cell));
    for (let j = tp; j < n - tp; j++, await rest()) for (let i = tp; i < n - tp; i++) {
      const o = j * n + i;
      const gx = (h[o + 1] - h[o - 1]) / (2 * cell), gz = (h[o + n] - h[o - n]) / (2 * cell);
      const l = 1 / Math.sqrt(1 + gx * gx + gz * gz);
      const sun = Math.max(0, (-gx * s.sun[0] + s.sun[1] - gz * s.sun[2]) * l);
      const around = (h[o - tp] + h[o + tp] + h[o - tp * n] + h[o + tp * n]) / 4;
      const tpi = clamp((h[o] - around) / 160, -0.6, 1.4);
      let cover = 0.8;
      if (s.colorAt(c.ox + i * cell, c.oz + j * cell, rgb)) cover = groundHeat(rgb);
      // snow throws the sun back; what trees and rocks stick out still warms a little
      if (s.snowLine !== undefined && cover > 0.3) cover *= 1 - 0.6 * smoothstep(-150, 250, c.heights[j * c.n + i] - s.snowLine);
      if (Math.abs(gx) + Math.abs(gz) < 1e-4 && h[o] === h[o + 1]) cover = Math.min(cover, 0.12); // lake or sea
      if (h[o] > this.cond.base - 250) cover *= 0.15;
      pot[o] = Math.pow(sun, 1.3) * cover * (0.55 + 0.75 * tpi + 0.35 * Math.min(1, Math.hypot(gx, gz)));
    }
    let peaks: Peaks[] = [];
    const suppress = (x: number, z: number, metres: number) => {
      const r = metres / cell, ci = (x - c.ox) / cell, cj = (z - c.oz) / cell, i0 = Math.max(0, Math.floor(ci - r)), j0 = Math.max(0, Math.floor(cj - r)), i1 = Math.min(n - 1, Math.floor(ci + r)), j1 = Math.min(n - 1, Math.floor(cj + r));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i - ci, j - cj) / r;
        if (d < 1) pot[j * n + i] *= d * d * d * 0.6;
      }
      for (const p of peaks) p.update(i0, j0, i1, j1);
    };
    let first = 0;
    if (keep.length) for (const v of pot) first = Math.max(first, v);
    for (const t of keep) { list.push(t); suppress(t.x, t.z, 1250); }
    const push = (x: number, z: number, q: number, hot: boolean) => {
      const ground = c.height(x, z);
      if (ground !== ground) return;
      const depth = Math.max(200, this.cond.base - ground);
      const period = lerp(14, 24, R()) * 60;
      list.push({
        x, z, ground,
        strength: k * lerp(4.3, 8, clamp01(q)) * clamp(Math.pow(depth / 1500, 0.4), 0.55, 1.25),
        radius: lerp(125, 205, R()) * clamp(Math.pow(depth / 1500, 0.35), 0.6, 1.3),
        period, duty: hot ? 0.93 : lerp(0.55, 0.78, clamp01(q)),
        offset: hot ? period * 0.3 : R() * period,
        active: 0, cloud: 0, top: this.cond.base + lerp(-60, 90, R()), seed: (R() * 1e6) | 0,
      });
      suppress(x, z, hot ? 900 : lerp(1000, 1500, R()));
    };
    if (s.launch && !s.coastal && !keep.length) {
      // The house thermal: the warmest ground a little below take-off, where a pilot arrives with height to spare.
      const L = s.launch, y0 = c.height(L.x, L.z), hd = L.heading * DEG;
      let best = -1, bx = 0, bz = 0;
      for (let a = -1.2; a <= 1.21; a += 0.2) for (let d = 260; d <= 2600; d += 90) {
        const x = L.x + Math.sin(hd + a) * d, z = L.z - Math.cos(hd + a) * d, room = y0 - d / 8 - c.height(x, z);
        const i = Math.round((x - c.ox) / cell), j = Math.round((z - c.oz) / cell);
        if (!(room > 60) || i < 0 || j < 0 || i >= n || j >= n) continue;
        const v = (pot[j * n + i] + 0.05) * Math.exp(-(((room - 190) / 110) ** 2)) * (1.15 - d / 3000) * (1 - 0.25 * Math.abs(a));
        if (v > best) { best = v; bx = x; bz = z; }
      }
      if (best > 0) push(bx, bz, 0.7, true);
    }
    // Mapped trigger points, except those right at take-off that nobody could reach with height to spare.
    for (const hs of s.hotspots) {
      if (!c.inside(hs.x, hs.z)) continue;
      if (s.launch && !s.coastal && Math.hypot(s.launch.x - hs.x, s.launch.z - hs.z) < 900) continue;
      if (!list.some((t) => Math.hypot(t.x - hs.x, t.z - hs.z) < 800)) push(hs.x, hs.z, hs.strength, true);
    }
    // Summits and ridges have the best triggers, but the lower slopes work too: every third one
    // is looked for there, so that a pilot who has sunk below the ridges finds a way up again.
    const deep = depthMap(h, n, Math.max(1, Math.round(900 / cell)));
    peaks = [new Peaks(n, (o) => pot[o]), new Peaks(n, (o) => pot[o] * deep[o])];
    for (let q = list.length; q < 112; q++, await rest()) {
      const low = q % 3 === 2, best = peaks[low ? 1 : 0].best(), v = best < 0 ? 0 : pot[best];
      if (low && (best < 0 || v < first * 0.16)) continue;
      if (best < 0) break;
      if (!first) first = v;
      if (v < first * 0.16) break;
      const i = best % n, j = (best / n) | 0;
      push(c.ox + (i + R() - 0.5) * cell, c.oz + (j + R() - 0.5) * cell, v / first, false);
    }
    this.thermals = list;
  }

  // ------------------------------------------------------------------ time

  private gust(t: number) {
    const c = this.cond, w = c.windSpeed / 3.6;
    const dir = (c.windDir + 9 * noise3(t / 75, 3.1, 0) + 4 * noise3(t / 19, 7.7, 0)) * DEG;
    const v = w * (1 + 0.16 * noise3(t / 28, 0.5, 9.2) + 0.1 * noise3(t / 7, 5.5, 2.2));
    this.ux = -Math.sin(dir) * v;
    this.uz = Math.cos(dir) * v;
  }

  private tickThermals(dt: number) {
    for (const q of this.thermals) {
      const ph = ((this.t + q.offset) % q.period) / q.period;
      const a = ph < q.duty ? smoothstep(0, 0.12, ph) * (1 - smoothstep(q.duty - 0.2, q.duty, ph)) : 0;
      q.active = a * (0.88 + 0.12 * noise3(this.t / 40, q.seed, 1.5));
      const lag = clamp01(((ph - 0.08) / 0.16)) * (1 - smoothstep(q.duty - 0.04, q.duty + 0.12, ph));
      q.cloud = dt > 0 ? damp(q.cloud, lag, 0.05, dt) : lag;
    }
  }

  /** Advance the weather and refresh what depends on the player's position. */
  update(dt: number, px: number, py: number, pz: number) {
    this.t += dt;
    this.gust(this.t);
    this.drift.x += this.ux * 0.8 * dt;
    this.drift.z += this.uz * 0.8 * dt;
    this.nearTimer -= dt;
    if (this.nearTimer <= 0) {
      this.nearTimer = 0.25;
      this.tickThermals(0.25);
      this.near = this.thermals.filter((q) => {
        const lean = this.lean(q, py);
        return q.active > 0.01 && Math.hypot(q.x + lean.x - px, q.z + lean.z - pz) < 1100;
      });
      this.updateShelter(px, py, pz);
      const f = this.fine;
      if (this.coarse?.fields && !this.solvingFine && (!f || !f.inside(px, pz, f.n * f.cell * 0.27))) void this.refine(px, pz);
    }
    this.shelter = damp(this.shelter, this.lee.shelter, 2, dt);
    this.rotor = damp(this.rotor, this.lee.rotor, 2, dt);
  }

  /** Friends fly in the same air: its clock follows theirs, unnoticed if it is only a little off. */
  follow(t: number, dt: number) {
    const d = t - this.t;
    if (Math.abs(d) < 0.7) { this.t += clamp(d, -0.04 * dt, 0.04 * dt); return; }
    // the eddies have been carried along as well, all the way from the beginning
    let u = d > 0 ? this.t : 0;
    if (!u) this.drift.x = this.drift.z = 0;
    for (const step = 0.5; u < t; u += step) { const h = Math.min(step, t - u); this.gust(u + h / 2); this.drift.x += this.ux * 0.8 * h; this.drift.z += this.uz * 0.8 * h; }
    this.t = t;
    this.gust(t);
    this.tickThermals(0);
    this.nearTimer = 0;
  }

  /** Takes over thermals that somebody else has worked out. */
  adopt(list: Thermal[]) {
    this.thermals = list;
    this.tickThermals(0);
    this.nearTimer = 0;
  }

  private ground(x: number, z: number) {
    const f = this.fine?.height(x, z);
    if (f !== undefined && f === f) return f;
    const c = this.coarse?.height(x, z);
    return c !== undefined && c === c ? c : this.s.terrain.heightAt(x, z);
  }

  /** Look upwind for terrain that blocks the wind. */
  private updateShelter(x: number, y: number, z: number) {
    const u = Math.hypot(this.ux, this.uz);
    let sh = 0, rot = 0;
    if (u > 0.5) {
      const dx = -this.ux / u, dz = -this.uz / u;
      for (const d of [90, 170, 280, 420, 600, 850, 1200, 1700, 2400]) {
        const over = this.ground(x + dx * d, z + dz * d) - y;
        const s = over / d;
        if (s > sh) sh = s;
        // the wake also reaches some way above the height of the obstacle
        const w = (over + d * 0.12) / d;
        if (w > rot) rot = w;
      }
    }
    this.lee.shelter = sh;
    this.lee.rotor = smoothstep(0.03, 0.32, rot) * smoothstep(3.2, 9, u);
  }

  // ------------------------------------------------------------------ sampling

  /** Horizontal offset of a thermal's axis at height y. */
  lean(q: Thermal, y: number) {
    const k = Math.max(0, Math.min(y, q.top) - q.ground) * this.slant(q);
    return { x: this.mean.x * k, z: this.mean.z * k };
  }
  /** Metres downwind for every metre up, per m/s of wind. */
  private slant(q: Thermal) {
    return 0.72 / (q.strength * 0.75 + 1.1);
  }
  /** Closeness to the core of the thermal last asked for, 0..1. */
  private core = 0;

  /** Where the cloud of a thermal sits. */
  cloudPos(q: Thermal) {
    const l = this.lean(q, q.top);
    return { x: q.x + l.x, y: q.top, z: q.z + l.z };
  }

  private thermalLift(q: Thermal, x: number, y: number, z: number, agl: number): number {
    const span = q.top - q.ground;
    const h = (y - q.ground) / span;
    this.core = 0;
    if (h > 1.04) return 0;
    const k = Math.max(0, Math.min(y, q.top) - q.ground) * this.slant(q), ax = q.x + this.mean.x * k, az = q.z + this.mean.z * k;
    if ((x - ax) ** 2 + (z - az) ** 2 > 18 * q.radius * q.radius) return 0; // most are far away, further than the edge below can lie
    const wob = 0.14 * q.radius;
    const cx = ax + wob * noise3(this.t / 45, y / 220, q.seed), cz = az + wob * noise3(this.t / 45, y / 220, q.seed + 31.7);
    const hh = clamp(h, 0.02, 1);
    let r = q.radius * (0.55 + 0.75 * Math.pow(hh, 0.45));
    let d2 = ((x - cx) ** 2 + (z - cz) ** 2) / (r * r);
    if (d2 > 6) return 0;
    // No thermal is a round column: the edge bulges in and out as bubbles rise past.
    r *= 1 + 0.3 * noise3((x - ax + q.x) / 75, y / 110 - this.t * 0.02, (z - az + q.z) / 75 + q.seed);
    d2 = ((x - cx) ** 2 + (z - cz) ** 2) / (r * r);
    // strongest in the lower middle, easing off below cloud base
    const prof = Math.pow(hh, 0.22) * (1.18 - 0.62 * hh) * (1 - smoothstep(0.97, 1.04, h));
    const w = q.strength * q.active * prof * smoothstep(0, 35, agl);
    this.core = Math.exp(-d2) * q.active * (1 - smoothstep(0.9, 1.04, h));
    // An even core, an edge one flies through in a few seconds, and a ring of sinking air around it.
    const d = Math.sqrt(d2);
    return 0.93 * w * (1 - smoothstep(0.3, 1, d) - 0.13 * Math.exp(-(((d - 1.4) / 0.4) ** 2)));
  }

  /**
   * Mean wind (without turbulence) at a point, m/s, into `out`.
   * `player` uses the precomputed neighbourhood of the player.
   */
  windAt(x: number, y: number, z: number, out: Float64Array, player = true): Float64Array {
    const g = this.s.terrain.heightAt(x, z);
    const agl = Math.max(0.5, y - g);
    const c = this.coarse;
    let ux = this.ux, uz = this.uz;
    let floor = g, ridge = g;
    if (c && this.maps) {
      floor = c.map(this.maps.floor, x, z, g);
      ridge = c.map(this.maps.ridge, x, z, g);
    }
    const depth = Math.max(1, ridge - floor);
    if (!this.s.coastal) {
      // Down in a valley the high wind is mostly out of reach.
      const e = smoothstep(0.15, 0.95, (y - floor) / depth);
      const k = lerp(1, lerp(0.32, 1, e), smoothstep(150, 700, depth));
      ux *= k; uz *= k;
    }
    const rough = this.s.coastal ? 0.05 : 0.25;
    const log = clamp(Math.log((agl + rough) / rough) / Math.log((60 + rough) / rough), 0.12, 1.12);
    if (player) {
      const sh = 1 - 0.8 * smoothstep(0.02, 0.4, this.shelter);
      ux *= sh; uz *= sh;
    }
    out[0] = ux; out[1] = 0; out[2] = uz;
    const speed = Math.hypot(ux, uz);
    const d = tmp3;
    d[0] = d[1] = d[2] = 0;
    c?.add(x, z, agl, ux, uz, d);
    this.fine?.add(x, z, agl, ux, uz, d);
    // Real slopes separate and block; the linear theory does not know that.
    const lim = 0.85 * speed + 1e-6;
    out[0] += lim * Math.tanh(d[0] / lim) * 0.8;
    out[2] += lim * Math.tanh(d[2] / lim) * 0.8;
    out[1] += lim * Math.tanh(d[1] / lim) * (d[1] > 0 ? 0.82 : 0.7);
    out[0] *= log; out[2] *= log;
    out[1] *= smoothstep(0, 9, agl);

    const heat = this.cond.thermals * this.heating();
    if (heat > 0 && c && this.maps && !this.s.coastal) {
      const v = 5.6 * heat * this.s.valleyWind * (1 - smoothstep(250, 720, y - floor)) * Math.min(1, log);
      out[0] += c.map(this.maps.valleyX, x, z, 0) * v;
      out[2] += c.map(this.maps.valleyZ, x, z, 0) * v;
      // Air creeping up sunny slopes.
      if (agl < 220) {
        const e = 35, gx = (this.ground(x + e, z) - this.ground(x - e, z)) / (2 * e), gz = (this.ground(x, z + e) - this.ground(x, z - e)) / (2 * e);
        const s2 = gx * gx + gz * gz, l = 1 / Math.sqrt(1 + s2), sun = this.s.sun;
        const ins = Math.max(0, (-gx * sun[0] + sun[1] - gz * sun[2]) * l);
        const a = 1.5 * heat * ins * Math.exp(-agl / 75) * smoothstep(0.08, 0.5, Math.sqrt(s2)) * smoothstep(0, 9, agl);
        out[0] += a * gx * l; out[2] += a * gz * l; out[1] += a * s2 * l;
      }
    }

    let lift = 0;
    const list = player ? this.near : this.thermals;
    let core = 0, slant = 0;
    for (const q of list) {
      if (q.active <= 0.01) continue;
      lift += this.thermalLift(q, x, y, z, agl);
      if (this.core > core) { core = this.core; slant = this.slant(q); }
    }
    if (core > 0) {
      // Rising air travels along the leaning column, slower than the wind that blows around it.
      const k = slant * Math.max(0, out[1] + lift), e = smoothstep(0.12, 0.6, core) * smoothstep(40, 160, agl);
      out[0] = lerp(out[0], this.mean.x * k, e);
      out[2] = lerp(out[2], this.mean.z * k, e);
    }
    // What goes up comes down: gentle sink between the thermals, with weak bubbles in it.
    const top = this.cond.base + 100;
    if (heat > 0) lift += ((player ? 1.1 * noise3((x - this.drift.x) / 140, y / 190 + this.t / 150, (z - this.drift.z) / 140) : 0) - 0.32) * heat * smoothstep(60, 400, agl) * (1 - smoothstep(top - 300, top, y));
    out[1] += lift;
    return out;
  }

  /** Density of the air, kg/m3: thinner higher up and on warm days, so wings fly faster and sink faster there. */
  density(y: number) {
    const c = this.cond, isa = 288.15 - 0.0065 * y, day = Math.cos(((c.dayOfYear - 200) / 365.25) * 2 * Math.PI) * (this.s.south ? -1 : 1);
    return (airDensity(y) * isa) / (isa + 2 + 9 * day + 4 * this.heating());
  }

  /** Daily rhythm of the sun's heating, 0..1. */
  heating() {
    const t = this.cond.time;
    return smoothstep(8.5, 12.5, t) * (1 - smoothstep(16.5, 19.8, t));
  }

  /** Fluctuation at a point, to be added to `windAt`. Smaller eddies reach only part of the wing. */
  turbulenceAt(x: number, y: number, z: number, sigma: number, out: Float64Array) {
    const px = x - this.drift.x, pz = z - this.drift.z, t = this.t;
    const a = 1 / 38, b = 1 / 11;
    const s1 = sigma * 1.5, s2 = sigma * 0.95;
    out[0] = s1 * noise3(px * a, y * a, pz * a + t * 0.04) + s2 * noise3(px * b + 40.37, y * b, pz * b + t * 0.09);
    out[1] = s1 * noise3(px * a + 17.3, y * a + t * 0.05, pz * a) + s2 * noise3(px * b, y * b + 60.71 + t * 0.1, pz * b);
    out[2] = s1 * noise3(px * a, y * a + 31.1, pz * a - t * 0.04) + s2 * noise3(px * b, y * b + 0.43, pz * b + 80.53 - t * 0.09);
  }

  /** How rough the air is at the player, m/s (standard deviation of gusts). */
  sigmaAt(x: number, y: number, z: number, agl: number) {
    const u = Math.hypot(this.ux, this.uz);
    let s = 0.1 + 0.1 * this.cond.thermals * this.heating();
    // mechanical turbulence over rough ground
    s += u * 0.07 * Math.exp(-agl / 90) * (this.s.coastal ? 0.35 : 1);
    s += this.rotor * u * 0.21;
    // the edge of a thermal is where rising and sinking air meet
    for (const q of this.near) {
      const l = this.lean(q, y), r = q.radius * (0.55 + 0.75 * Math.pow(clamp((y - q.ground) / (q.top - q.ground), 0.02, 1), 0.45));
      const d = Math.hypot(x - q.x - l.x, z - q.z - l.z) / r;
      s += q.strength * q.active * 0.14 * Math.exp(-(((d - 0.85) / 0.5) ** 2)) * (1 - smoothstep(1, 1.05, (y - q.ground) / (q.top - q.ground)));
    }
    this.roughness = s * this.cond.turbulence;
    return this.roughness;
  }

  get wind() {
    return { x: this.ux, z: this.uz };
  }
  get rotorLevel() {
    return this.rotor;
  }

  /** Terrain shadow for the current sun. */
  shade(sun: [number, number, number]): Promise<Uint8Array> {
    const c = this.coarse!;
    if (!this.worker) return Promise.resolve(new Uint8Array(c.n * c.n).fill(255));
    const id = this.nextId++;
    return new Promise((res) => {
      this.waits.set(id, (r) => r.type === 'shade' && res(r.shade));
      this.worker!.postMessage({ type: 'shade', id, heights: c.heights, n: c.n, cell: c.cell, sun } satisfies WeatherJob);
    });
  }

  dispose() {
    this.worker?.terminate();
  }
}

/** How well a surface heats the air above it, judged by its colour from above. */
export function groundHeat([r, g, b]: [number, number, number]): number {
  const l = (r * 0.3 + g * 0.59 + b * 0.11) / 255;
  if (b > r + 12 && b > g * 0.92 && l < 0.6) return 0.08; // water
  if (l > 0.78) return 0.15; // snow, ice, cloud
  if (g > r && l < 0.27) return 0.62; // forest
  if (r >= g * 0.97) return 1.12; // rock, dry fields, roofs
  return 0.85; // meadow
}
