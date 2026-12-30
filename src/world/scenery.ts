/**
 * What stands on the terrain near the player: forests, houses and cableways from
 * OpenStreetMap, coloured from the aerial photo underneath so they blend into it.
 */
import * as THREE from 'three';
import { clamp, lerp } from '../core/math';
import { solidMaterial } from '../render/objects';
import { tint, merge } from '../render/sdf';
import type { Quality } from '../render/stage';
import { houseMaterial } from '../render/houses';
import type { SunShadows } from '../render/shadows';
import { COVER, COVER_N } from '../workers/cover';
import { HALF_WIDTH } from '../workers/roads';
import type { ForgetRequest, Label, RaiseReply, RaiseRequest, VectorReply, VectorRequest } from '../workers/vector.worker';
import type { GeoFrame } from './geo';
import type { Falls } from './falls';
import type { Forest } from './forest';
import type { Roads } from './roads';
import { vectorUrl } from './sources';
import type { Terrain } from './terrain';
import { Surveyed, type Known } from './surveyed';
import { chair, gondola, tram } from './vehicles';

const Z = 14;
/** Which model hangs on which kind of lift: cabins, chairs, the big cabins of aerial tramways. */
const LIFTS = [['gondola', 'mixed_lift'], ['chair_lift'], ['cable_car']];
const CABINS: [number, number, number][] = [[0.60, 0.03, 0.03], [0.72, 0.72, 0.70], [0.05, 0.16, 0.42], [0.78, 0.50, 0.02], [0.06, 0.28, 0.16], [0.16, 0.17, 0.19]];
interface Tile {
  key: string;
  state: 'loading' | 'ready' | 'failed';
  x: number;
  y: number;
  ox: number;
  oz: number;
  size: number;
  data: VectorReply | null;
  houses: THREE.Mesh | null;
  caster: THREE.Mesh | null;
  raising: boolean;
  /** Heights the houses were set on, when that was, and which house to look at next. */
  ground: Float32Array | null;
  raised: number;
  look: number;
  used: number;
  /** Where every house begins in the index, the index with all of them, and which make way for a surveyed one. */
  from: Uint32Array | null;
  whole: Uint32Array | null;
  gone: Uint8Array | null;
  /** Rectangle around every house: x and z from and to, m from the corner. */
  rects: Float32Array | null;
}

interface Solid {
  x: number;
  z: number;
  y0: number;
  y1: number;
  r: number;
  tree: boolean;
  /** For houses: half sizes and angle. */
  hl: number;
  hw: number;
  a: number;
}

interface CablePlan { kind: string; ax: number; az: number; bx: number; bz: number; L: number }
interface Cable {
  kind: string;
  pts: THREE.Vector3[];
  /** Length and direction on the map of every span. */
  legs: Float64Array;
  length: number;
  cabins: number;
}

export class Scenery {
  readonly group = new THREE.Group();
  readonly labels: Label[] = [];
  /** Every named mountain on the map tiles seen so far. */
  readonly peaks: Label[] = [];
  private readonly worker: Worker;
  private readonly tiles = new Map<string, Tile>();
  private readonly waits = new Map<number, (r: VectorReply) => void>();
  private readonly raises = new Map<number, (r: RaiseReply) => void>();
  private readonly houseMat = houseMaterial();
  private readonly cabinMat = solidMaterial({ instanced: true });
  private readonly solid = solidMaterial();
  private url = '';
  private nextId = 1;
  private frame = 0;
  /** What stands around the last few places that were asked about: glider and cameras ask in turns. */
  private near: { x: number; z: number; until: number; all: Solid[] }[] = [];
  private readonly cables: Cable[] = [];
  private readonly cableKeys = new Set<string>();
  private readonly cableGroup = new THREE.Group();
  private cabins: THREE.InstancedMesh[] = [];
  private readonly labelTiles = new Set<string>();
  private readonly rgb: [number, number, number] = [0, 0, 0];
  private time = 0;
  /** Something has arrived: ask for the next pieces right away. */
  private due = true;
  loadedTiles = 0;
  private closed = false;
  forest: Forest | null = null;
  roads: Roads | null = null;
  falls: Falls | null = null;
  private readonly real: Surveyed | null = null;

  constructor(private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly q: Quality, private readonly alpineHouses: boolean, private readonly shadows: SunShadows, private readonly free: VectorRequest['free'], swiss = false) {
    this.worker = new Worker(new URL('../workers/vector.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<VectorReply | RaiseReply>) => {
      const d = e.data;
      if ('position' in d) { this.raises.get(d.id)?.(d); this.raises.delete(d.id); return; }
      this.waits.get(d.id)?.(d);
      this.waits.delete(d.id);
      this.due = true;
    };
    if (swiss && q.survey) {
      this.real = new Surveyed(geo, terrain, q.survey, this.houseMat, shadows, free, (x, z) => this.houseAt(x, z));
      this.real.onChange = (x0, z0, x1, z1) => { for (const t of this.tiles.values()) if (t.houses && t.ox < x1 && t.oz < z1 && t.ox + t.size > x0 && t.oz + t.size > z0) this.makeWay(t); this.near.length = 0; };
      this.group.add(this.real.group);
    }
    this.group.add(this.cableGroup);
    const ask = () => { if (!this.closed) vectorUrl().then((u) => { this.url = u; this.due = true; }, () => setTimeout(ask, 8000)); };
    ask();
  }

  private ask(z: number, x: number, y: number, labelsOnly: boolean): Promise<VectorReply> {
    const id = this.nextId++, o = this.geo.tileOrigin(z, x, y);
    return new Promise((res) => {
      this.waits.set(id, res);
      this.worker.postMessage({ id, url: this.url, z, x, y, ox: o.x, oz: o.z, size: this.geo.tileSize(z), labelsOnly, free: this.free } satisfies VectorRequest);
    });
  }

  /** Names of far peaks and towns, from the four overview tiles around a point. */
  private loadLabels(x: number, z: number) {
    const c = this.geo.tileAt(10, x, z), cx = Math.floor(c.x - 0.5), cy = Math.floor(c.y - 0.5);
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const k = `${cx + i}/${cy + j}`;
      if (this.labelTiles.has(k)) continue;
      this.labelTiles.add(k);
      void this.ask(10, cx + i, cy + j, true).then((r) => { if (!r.ok) setTimeout(() => this.labelTiles.delete(k), 12000); this.labels.push(...r.labels); this.peaks.push(...r.labels.filter((l) => l.kind === 'peak')); });
    }
  }

  /** @param hidden nobody sees the picture yet, and everything waits for what is still missing */
  update(dt: number, cam: THREE.Vector3, focus: { x: number; y: number; z: number }, hidden = false) {
    this.frame++;
    this.time += dt;
    this.eye.copy(cam);
    if (!this.url) return;
    // names come last: half a megabyte that nothing waits for
    if ((this.frame % 60 === 1 || !this.labelTiles.size) && !(hidden && this.todo)) this.loadLabels(focus.x, focus.z);
    const size = this.geo.tileSize(Z);
    if (this.frame % (hidden ? 3 : 12) === 1 || this.due) {
      this.due = false;
      // ---- which map tiles are needed
      const reach = Math.max(this.q.scenery * 1.1, this.q.forest.reach, 1200);
      const a = this.geo.tileAt(Z, cam.x - reach, cam.z - reach), b = this.geo.tileAt(Z, cam.x + reach, cam.z + reach);
      let loading = 0;
      for (const t of this.tiles.values()) if (t.state === 'loading') loading++;
      const want: { d: number; x: number; y: number }[] = [];
      for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
        const key = `${x}/${y}`, t = this.tiles.get(key);
        if (t) { t.used = this.frame; continue; }
        const o = this.geo.tileOrigin(Z, x, y);
        want.push({ x, y, d: Math.hypot(o.x + size / 2 - focus.x, o.z + size / 2 - focus.z) });
      }
      want.sort((p, r) => p.d - r.d);
      for (const w of want) {
        if (loading++ >= 4) break;
        this.loadTile(w.x, w.y);
      }
      for (const [k, t] of this.tiles) if (t.state !== 'loading' && (this.frame - t.used > 900 || (t.state === 'failed' && this.time - t.raised > 12))) { this.dropTile(t); this.tiles.delete(k); }
      for (const t of this.tiles.values()) if (t.state === 'ready' && t.data) this.refreshHouses(t, cam);
    }
    this.real?.update(dt, cam, hidden);
    this.moveCabins(cam);
  }

  /** Pieces that are still on their way. */
  get todo() {
    let n = (this.tiles.size ? 0 : 1) + (this.real?.todo ?? 0);
    for (const t of this.tiles.values()) if (t.state === 'loading' || t.raising || (!t.ground && this.wanted(t))) n++;
    return n;
  }

  private loadTile(x: number, y: number) {
    const o = this.geo.tileOrigin(Z, x, y), key = `${x}/${y}`;
    const t: Tile = { key, state: 'loading', x, y, ox: o.x, oz: o.z, size: this.geo.tileSize(Z), data: null, houses: null, caster: null, raising: false, ground: null, raised: 0, look: 0, used: this.frame, from: null, whole: null, gone: null, rects: null };
    this.tiles.set(key, t);
    void this.ask(Z, x, y, false).then((r) => {
      t.state = r.ok ? 'ready' : 'failed';
      t.data = r;
      t.raised = this.time;
      if (!r.ok) return;
      this.loadedTiles++;
      this.peaks.push(...r.labels.filter((l) => l.kind === 'peak'));
      for (const l of r.lines) this.addCable(l.kind, l.pts);
      this.roads?.add(key, r.roads);
      this.falls?.add(key, x, y, t.ox, t.oz, t.size, r.streams);
      if (this.real) {
        const n = r.outlineAt.length - 1, mid = new Float32Array(n * 2), rects = (t.rects = new Float32Array(n * 4));
        for (let i = 0; i < n; i++) {
          let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
          for (let k = r.outlineAt[i]; k < r.outlineAt[i + 1]; k++) { const x = r.outline[k * 2], z = r.outline[k * 2 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
          rects.set([x0, z0, x1, z1], i * 4);
        }
        for (let i = 0; i < n; i++) { mid[i * 2] = t.ox + r.outline[r.outlineAt[i] * 2]; mid[i * 2 + 1] = t.oz + r.outline[r.outlineAt[i] * 2 + 1]; }
        this.real.expect(mid);
      }
    });
  }

  // ------------------------------------------------------------------ houses

  private readonly eye = new THREE.Vector3(1e9, 0, 0);
  /** Do houses stand here, close enough to be drawn, on ground that is known well enough? */
  private wanted(t: Tile) {
    if (t.state !== 'ready' || !t.data || t.data.outlineAt.length < 2) return false;
    return Math.hypot(Math.max(t.ox - this.eye.x, 0, this.eye.x - t.ox - t.size), Math.max(t.oz - this.eye.z, 0, this.eye.z - t.oz - t.size)) < this.q.scenery * 0.95 && this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2) <= 9;
  }

  private refreshHouses(t: Tile, cam: THREE.Vector3) {
    const d = Math.hypot(Math.max(t.ox - cam.x, 0, cam.x - t.ox - t.size), Math.max(t.oz - cam.z, 0, cam.z - t.oz - t.size)), R = this.q.scenery;
    if (t.houses) t.houses.visible = d < R;
    const o = t.data!.outline, at = t.data!.outlineAt, n = at.length - 1;
    if (d > R * 0.95 || !n || t.raising) return;
    /** Height of the ground in the middle of a house and at its lowest corner. */
    const under = (i: number, out: [number, number]) => {
      let x = 0, z = 0, low = Infinity;
      const m = at[i + 1] - at[i];
      for (let k = at[i]; k < at[i + 1]; k++) { const px = o[k * 2], pz = o[k * 2 + 1]; x += px / m; z += pz / m; low = Math.min(low, this.terrain.heightAt(t.ox + px, t.oz + pz)); }
      out[0] = this.terrain.heightAt(t.ox + x, t.oz + z); out[1] = Math.min(low, out[0]);
      this.mid[0] = t.ox + x; this.mid[1] = t.oz + z;
    };
    const h = this.seat;
    if (t.ground) {
      // Finer ground has arrived somewhere: look at some houses each time, and set all on it again where one floats or sinks in.
      if (this.time - t.raised < 2.5) return;
      let off = false;
      for (let c = Math.min(n, 220); c > 0 && !off; c--) {
        const i = (t.look = (t.look + 1) % n), k = at[i];
        const far = Math.hypot(t.ox + o[k * 2] - cam.x, t.oz + o[k * 2 + 1] - cam.z);
        if (far > R) continue;
        under(i, h);
        off = Math.max(Math.abs(h[0] - t.ground[i * 2]), Math.abs(h[1] - t.ground[i * 2 + 1])) > 0.35 + far * 0.002;
      }
      if (!off) return;
    } else if (this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2) > 9) return;
    t.raised = this.time;
    t.raising = true;
    const ground = new Float32Array(n * 2), roofs = new Uint8Array(n * 3), rgb = this.rgb;
    for (let i = 0; i < n; i++) {
      under(i, h);
      ground[i * 2] = h[0]; ground[i * 2 + 1] = h[1];
      if (this.terrain.colorAt(this.mid[0], this.mid[1], rgb, true)) roofs.set(rgb, i * 3); else roofs.set([128, 92, 74], i * 3);
    }
    t.ground = ground.slice();
    const id = this.nextId++;
    this.raises.set(id, (r) => { t.raising = false; if (t.data) this.putHouses(t, r); });
    this.worker.postMessage({ raise: true, id, key: t.key, ground, roofs, alpine: this.alpineHouses } satisfies RaiseRequest, [ground.buffer, roofs.buffer]);
  }
  private readonly seat: [number, number] = [0, 0];
  private readonly mid: [number, number] = [0, 0];

  /** Hides the houses in whose place a surveyed one stands, and brings back the others. */
  private makeWay(t: Tile) {
    const d = t.data, index = t.houses?.geometry.index;
    if (!this.real || !d || !index || !t.from || !t.whole || !t.gone) return;
    let changed = false;
    for (let i = 0; i < t.gone.length; i++) {
      const gone = this.real.covers(d.outline, d.outlineAt[i], d.outlineAt[i + 1], t.ox, t.oz) ? 1 : 0;
      if (gone === t.gone[i]) continue;
      t.gone[i] = gone;
      changed = true;
      const a = t.from[i], b = t.from[i + 1], to = index.array as Uint32Array;
      if (gone) to.fill(0, a, b); else to.set(t.whole.subarray(a, b), a);
      index.addUpdateRange(a, b - a);
    }
    if (changed) { index.needsUpdate = true; this.shadows.touch(); }
  }

  /** The house of the map in this place. */
  private houseAt(x: number, z: number): Known | null {
    for (const t of this.tiles.values()) {
      if (!t.data || x < t.ox - 40 || z < t.oz - 40 || x > t.ox + t.size + 40 || z > t.oz + t.size + 40) continue;
      const { outline: o, outlineAt: at, look } = t.data, px = x - t.ox, pz = z - t.oz, b = t.rects!;
      for (let i = 0; i + 1 < at.length; i++) {
        if (px < b[i * 4] || pz < b[i * 4 + 1] || px > b[i * 4 + 2] || pz > b[i * 4 + 3]) continue;
        let inside = false;
        for (let k = at[i], j = at[i + 1] - 1; k < at[i + 1]; j = k++) if (o[k * 2 + 1] > pz !== o[j * 2 + 1] > pz && px < ((o[j * 2] - o[k * 2]) * (pz - o[k * 2 + 1])) / (o[j * 2 + 1] - o[k * 2 + 1]) + o[k * 2]) inside = !inside;
        if (inside) return { seed: look[i * 3], colour: look[i * 3 + 1] };
      }
    }
    return null;
  }

  private putHouses(t: Tile, r: RaiseReply) {
    this.takeHouses(t);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 4, true));
    g.setAttribute('wall', new THREE.BufferAttribute(r.wall, 4));
    g.setAttribute('color', new THREE.BufferAttribute(r.color, 4, true));
    g.setIndex(new THREE.BufferAttribute(r.index, 1));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.houseMat);
    m.position.set(t.ox, 0, t.oz);
    this.group.add(m);
    t.houses = m;
    if (this.real) { t.from = r.from; t.whole = r.index.slice(); t.gone = new Uint8Array(r.from.length - 1); this.makeWay(t); }
    t.caster = new THREE.Mesh(g, this.shadows.solid);
    t.caster.position.copy(m.position);
    t.caster.frustumCulled = false;
    t.caster.userData = { x: t.ox + t.size / 2, z: t.oz + t.size / 2, r: t.size * 0.71 };
    this.shadows.scene.add(t.caster);
    this.shadows.touch();
    this.near.length = 0;
  }

  private takeHouses(t: Tile) {
    if (t.caster) { this.shadows.scene.remove(t.caster); t.caster = null; }
    if (!t.houses) return;
    this.group.remove(t.houses);
    t.houses.geometry.dispose();
    t.houses = null;
  }

  private dropTile(t: Tile) {
    this.takeHouses(t);
    this.roads?.remove(t.key);
    this.falls?.remove(t.key);
    this.lastCover = null;
    t.data = null;
    this.worker.postMessage({ forget: t.key } satisfies ForgetRequest);
  }

  // ------------------------------------------------------------------ cableways

  /** Straight in plan, so the supports follow from the terrain: a cable hangs over its hull. */
  private addCable(kind: string, pts: number[]) {
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 60) continue;
      const key = `${Math.round((ax + bx) / 90)},${Math.round((az + bz) / 90)}`;
      if (this.cableKeys.has(key)) continue;
      this.cableKeys.add(key);
      this.pendingCables.push({ kind, ax, az, bx, bz, L });
    }
    void this.buildCables();
  }
  private readonly pendingCables: CablePlan[] = [];
  private laying = false;

  /** Exact heights along a cable, straight from the elevation service: the ground on screen may still be coarse. */
  private async survey(c: CablePlan): Promise<(x: number, z: number) => number> {
    const N = 512;
    let z = 14, x0 = 0, y0 = 0, nx = 0, ny = 0;
    for (; z > 11; z--) {
      const a = this.geo.tileAt(z, Math.min(c.ax, c.bx), Math.min(c.az, c.bz)), b = this.geo.tileAt(z, Math.max(c.ax, c.bx), Math.max(c.az, c.bz));
      x0 = Math.floor(a.x * N) - 3; y0 = Math.floor(a.y * N) - 3; nx = Math.ceil(b.x * N) - x0 + 4; ny = Math.ceil(b.y * N) - y0 + 4;
      if (nx * ny < 700000) break;
    }
    const H = await this.terrain.requestGrid(z, x0, y0, nx, ny);
    return (px, pz) => {
      const t = this.geo.tileAt(z, px, pz), u = clamp(t.x * N - x0 - 0.5, 0, nx - 1.001), v = clamp(t.y * N - y0 - 0.5, 0, ny - 1.001), i = u | 0, j = v | 0, f = u - i, g = v - j, o = j * nx + i;
      return (H[o] * (1 - f) + H[o + 1] * f) * (1 - g) + (H[o + nx] * (1 - f) + H[o + nx + 1] * f) * g;
    };
  }

  private async buildCables() {
    if (this.laying) return;
    this.laying = true;
    while (this.pendingCables.length && !this.closed) {
      const c = this.pendingCables.shift()!, ground = await this.survey(c);
      if (this.closed) return;
      const clear = c.kind === 'cable_car' ? 20 : c.kind === 'chair_lift' ? 9 : 12.5;
      const n = Math.max(2, Math.ceil(c.L / 20)), prof: [number, number][] = [];
      for (let k = 0; k <= n; k++) {
        const t = k / n, end = k === 0 || k === n;
        prof.push([t * c.L, ground(lerp(c.ax, c.bx, t), lerp(c.az, c.bz, t)) + (end ? (c.kind === 'cable_car' ? 10 : 7) : clear)]);
      }
      // upper hull = where towers must stand
      const hull: [number, number][] = [];
      for (const p of prof) {
        while (hull.length > 1) {
          const [x1, y1] = hull[hull.length - 2], [x2, y2] = hull[hull.length - 1];
          if ((y2 - y1) * (p[0] - x1) <= (p[1] - y1) * (x2 - x1)) hull.pop(); else break;
        }
        hull.push(p);
      }
      const at = (d: number, y: number) => new THREE.Vector3(lerp(c.ax, c.bx, d / c.L), y, lerp(c.az, c.bz, d / c.L));
      const line: THREE.Vector3[] = [], parts: THREE.BufferGeometry[] = [], base = at(0, prof[0][1]);
      const maxSpan = c.kind === 'cable_car' ? 1e9 : 260, sag0 = c.kind === 'cable_car' ? 16000 : 9000;
      for (let k = 0; k + 1 < hull.length; k++) {
        const [d0, y0] = hull[k], [d1, y1] = hull[k + 1], m = Math.max(1, Math.ceil((d1 - d0) / maxSpan));
        for (let p = 0; p < m; p++) {
          const e0 = lerp(d0, d1, p / m), e1 = lerp(d0, d1, (p + 1) / m), h0 = lerp(y0, y1, p / m), h1 = lerp(y0, y1, (p + 1) / m);
          // it hangs through between the towers, but never onto the ground
          let sag = Math.min(18, (e1 - e0) ** 2 / sag0);
          for (let s = 1; s < 8; s++) { const u = s / 8, q = at(lerp(e0, e1, u), 0); sag = Math.min(sag, Math.max(0, (lerp(h0, h1, u) - ground(q.x, q.z) - clear * 0.72) / (4 * u * (1 - u)))); }
          for (let s = 0; s < 6; s++) { const u = s / 6; line.push(at(lerp(e0, e1, u), lerp(h0, h1, u) - 4 * sag * u * (1 - u))); }
          if (!(k === 0 && p === 0)) { const q = at(e0, h0); parts.push(this.tower(q, c, ground(q.x, q.z), base)); }
        }
      }
      line.push(at(c.L, hull[hull.length - 1][1]));
      let len = 0;
      for (let k = 1; k < line.length; k++) len += line[k].distanceTo(line[k - 1]);
      const cab = c.kind === 'cable_car' ? 2 : Math.floor(len / (c.kind === 'chair_lift' ? 45 : 95)) * 2;
      const legs = new Float64Array(line.length * 3);
      for (let i = 0; i + 1 < line.length; i++) { const p = line[i], q = line[i + 1], l = Math.hypot(q.x - p.x, q.z - p.z) || 1; legs.set([p.distanceTo(q) || 1, (q.x - p.x) / l, (q.z - p.z) / l], i * 3); }
      this.cables.push({ kind: c.kind, pts: line, legs, length: len, cabins: cab });
      const dir = new THREE.Vector3(c.bx - c.ax, 0, c.bz - c.az).normalize(), side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(2.4);
      for (const s of [-1, 1]) parts.push(this.wire(line.map((p) => p.clone().addScaledVector(side, s).sub(base))));
      const mesh = new THREE.Mesh(merge(parts), this.solid);
      mesh.geometry.computeBoundingSphere();
      mesh.position.copy(base);
      this.cableGroup.add(mesh);
      this.rebuildCabins();
    }
    this.laying = false;
  }

  private wire(pts: THREE.Vector3[]) {
    // thin three-sided tube: visible from far away yet cheap
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    pts.forEach((p, k) => {
      for (let s = 0; s < 3; s++) {
        const a = (s / 3) * Math.PI * 2;
        pos.push(p.x + Math.cos(a) * 0.05, p.y + Math.sin(a) * 0.05, p.z + Math.cos(a) * 0.05);
        nor.push(Math.cos(a) * 0.7, Math.sin(a), Math.cos(a) * 0.7);
      }
      if (k) for (let s = 0; s < 3; s++) { const a = (k - 1) * 3 + s, b = (k - 1) * 3 + ((s + 1) % 3); idx.push(a, b, a + 3, b, b + 3, a + 3); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
    g.setIndex(idx);
    return tint(g, 0.03, 0.03, 0.035, 0.2);
  }

  private tower(p: THREE.Vector3, c: CablePlan, y: number, base: THREE.Vector3) {
    const h = Math.max(4, p.y - y);
    const mast = new THREE.CylinderGeometry(0.28, 0.5, h + 2, 8); mast.translate(0, h / 2 - 1, 0);
    const arm = new THREE.BoxGeometry(0.35, 0.35, 5.6); arm.translate(0, h + 0.1, 0);
    const wheels = new THREE.BoxGeometry(1.5, 0.22, 0.2), g = merge([tint(mast, 0.42, 0.44, 0.45, 0.1), tint(arm, 0.42, 0.44, 0.45, 0.1), ...[-2.4, 2.4].map((z) => tint(wheels.clone().translate(0, h - 0.12, z), 0.05, 0.05, 0.055, 0.2))]);
    g.rotateY(-Math.atan2(c.bz - c.az, c.bx - c.ax)).translate(p.x - base.x, y - base.y, p.z - base.z);
    return g;
  }

  private rebuildCabins() {
    for (const m of this.cabins) { this.cableGroup.remove(m); m.geometry.dispose(); m.dispose(); }
    this.cabins = LIFTS.map((kinds, k) => {
      const n = this.cables.reduce((s, c) => s + (kinds.includes(c.kind) ? c.cabins : 0), 0), g = [gondola(), chair(), tram()][k], m = new THREE.InstancedMesh(g, this.cabinMat, Math.max(1, n)), t = new Float32Array(Math.max(1, n) * 4);
      // every lift has its own colour; the padding of chairs stays dark
      let o = 0;
      for (const c of this.cables) if (kinds.includes(c.kind)) { const p = CABINS[Math.abs(Math.round(c.pts[0].x + c.pts[0].z)) % CABINS.length]; for (let i = 0; i < c.cabins; i++) { t.set(k === 1 ? [1, 1, 1, 0] : [...p, 1], o); o += 4; } }
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(t, 4));
      m.count = 0;
      m.frustumCulled = false;
      this.cableGroup.add(m);
      return m;
    });
  }

  private moveCabins(cam: THREE.Vector3) {
    if (!this.cabins.length || !this.cables.length) return;
    const n = this.cabins.map(() => 0);
    // Instances are placed relative to the first cable to keep numbers small.
    const base = this.cables[0].pts[0];
    for (const m of this.cabins) m.position.copy(base);
    for (const c of this.cables) {
      const { pts, legs } = c, A = pts[0], B = pts[pts.length - 1];
      // a cabin two kilometres away is smaller than a pixel
      if (Math.hypot((A.x + B.x) / 2 - cam.x, (A.z + B.z) / 2 - cam.z) > c.length * 0.55 + 2300) continue;
      const v = c.kind === 'cable_car' ? 8 : c.kind === 'chair_lift' ? 2.5 : 5.5, loop = c.length * 2, k = Math.max(0, LIFTS.findIndex((q) => q.includes(c.kind))), m = this.cabins[k], M = m.instanceMatrix.array;
      for (let i = 0; i < c.cabins; i++) {
        let s = (this.time * v + (i / c.cabins) * loop) % loop, a = 0;
        const back = s > c.length;
        if (back) s = loop - s;
        while (a < pts.length - 2 && s > legs[a * 3]) s -= legs[a++ * 3];
        const p = pts[a], q = pts[a + 1], t = clamp(s / legs[a * 3], 0, 1), dx = legs[a * 3 + 1], dz = legs[a * 3 + 2], side = back ? 2.4 : -2.4, f = back ? 1 : -1, o = n[k]++ * 16;
        // models look along -z; those on the way back face the other way
        M[o] = f * dz; M[o + 2] = -f * dx; M[o + 5] = 1; M[o + 8] = f * dx; M[o + 10] = f * dz; M[o + 15] = 1;
        M[o + 1] = M[o + 3] = M[o + 4] = M[o + 6] = M[o + 7] = M[o + 9] = M[o + 11] = 0;
        M[o + 12] = lerp(p.x, q.x, t) - base.x - dz * side; M[o + 13] = lerp(p.y, q.y, t) - base.y; M[o + 14] = lerp(p.z, q.z, t) - base.z + dx * side;
      }
    }
    this.cabins.forEach((m, k) => { if (m.count || n[k]) m.instanceMatrix.needsUpdate = true; m.count = n[k]; });
  }

  // ------------------------------------------------------------------ collisions

  private gather(x: number, z: number) {
    const R = 54, all: Solid[] = [];
    this.forest?.each(x, z, R, (tx, ty, tz, h, r) => { if (h > 3) all.push({ x: tx, z: tz, y0: ty, y1: ty + h * 0.93, r: Math.min(r * 0.72, h * 0.3) + 0.2, tree: true, hl: 0, hw: 0, a: 0 }); });
    for (const t of this.tiles.values()) {
      if (!t.houses || !t.data || x < t.ox - 60 || z < t.oz - 60 || x > t.ox + t.size + 60 || z > t.oz + t.size + 60) continue;
      const H = t.data!.houses;
      for (let i = 0; i < H.length; i += 6) if (Math.abs(H[i] - x) < R + 30 && Math.abs(H[i + 1] - z) < R + 30) {
        const y = this.terrain.heightAt(H[i], H[i + 1]);
        all.push({ x: H[i], z: H[i + 1], y0: y - 2, y1: y + Math.max(3, H[i + 5]), r: 0, tree: false, hl: H[i + 2], hw: H[i + 3], a: H[i + 4] });
      }
    }
    this.real?.each(x, z, R, (cx, cz, hl, hw, a, y0, y1) => all.push({ x: cx, z: cz, y0: y0 - 2, y1, r: 0, tree: false, hl, hw, a }));
    if (this.near.length > 9) this.near.pop();
    this.near.unshift({ x, z, until: this.time + 6, all });
    return all;
  }
  private around(x: number, z: number) {
    const i = this.near.findIndex((n) => Math.hypot(x - n.x, z - n.z) < 32);
    if (i < 0) return this.gather(x, z);
    const n = this.near[i];
    if (n.until < this.time) { this.near.splice(i, 1); return this.gather(x, z); } // more may have arrived
    return n.all;
  }

  obstacle(x: number, y: number, z: number, r: number): 'tree' | 'house' | 'line' | null {
    for (const o of this.around(x, z)) {
      if (y > o.y1 || y < o.y0 - 1) continue;
      const dx = x - o.x, dz = z - o.z;
      if (o.tree) {
        // crowns narrow towards the top
        const k = 1 - (y - o.y0) / (o.y1 - o.y0);
        if (dx * dx + dz * dz < (r * 0.6 + o.r * (0.35 + 0.9 * k)) ** 2) return 'tree';
      } else {
        const c = Math.cos(o.a), s = Math.sin(o.a);
        if (Math.abs(dx * c + dz * s) < o.hl + r * 0.4 && Math.abs(-dx * s + dz * c) < o.hw + r * 0.4) return 'house';
      }
    }
    for (const c of this.cables) {
      for (let i = 0; i + 1 < c.pts.length; i++) {
        const a = c.pts[i], b = c.pts[i + 1];
        if (Math.min(a.x, b.x) - 6 > x || Math.max(a.x, b.x) + 6 < x || Math.min(a.z, b.z) - 6 > z || Math.max(a.z, b.z) + 6 < z) continue;
        const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
        const t = clamp(((x - a.x) * abx + (y - a.y) * aby + (z - a.z) * abz) / (abx * abx + aby * aby + abz * abz), 0, 1);
        // pilot and lines reach from the seat up to the canopy
        for (const up of [0, 2, 4, 6]) if (Math.hypot(x - a.x - abx * t, y + up - a.y - aby * t, z - a.z - abz * t) < 2.6) return 'line';
      }
    }
    return null;
  }

  get cableCount() {
    return this.cables.length;
  }
  private lastX = -1;
  private lastY = -1;
  private lastCover: Uint8Array | null = null;
  /** Open water according to the map; undefined where the map has not arrived. */
  waterAt(x: number, z: number): boolean | undefined {
    const k = this.kindAt(x, z);
    return k === undefined ? undefined : k === COVER.water;
  }
  /** Kind of land according to the map. */
  kindAt(x: number, z: number): number | undefined {
    const c = this.geo.tileAt(Z, x, z), tx = Math.floor(c.x), ty = Math.floor(c.y);
    if (tx !== this.lastX || ty !== this.lastY || !this.lastCover) { this.lastX = tx; this.lastY = ty; this.lastCover = this.coverOf(tx, ty); }
    const g = this.lastCover;
    if (!g) return undefined;
    return g[Math.floor((c.y - Math.floor(c.y)) * COVER_N) * COVER_N + Math.floor((c.x - Math.floor(c.x)) * COVER_N)];
  }
  /** Land cover of a level 14 tile, once it has arrived. */
  coverOf(x: number, y: number): Uint8Array | null {
    const t = this.tiles.get(`${x}/${y}`);
    return t?.state === 'ready' && t.data ? t.data.cover : null;
  }

  /** Roads of a level 14 tile as pieces: from x, z to x, z and half the width, in local metres; only those that touch a square. */
  roadsIn(x: number, y: number, ox: number, oz: number, size: number): Float32Array {
    const r = this.tiles.get(`${x}/${y}`)?.data?.roads, out: number[] = [];
    if (!r) return new Float32Array(0);
    for (let l = 0; l + 1 < r.at.length; l++) {
      if (r.info[l * 2 + 1] & 1) continue; // tunnels
      const w = HALF_WIDTH[r.info[l * 2]];
      for (let k = r.at[l]; k + 1 < r.at[l + 1]; k++) {
        const ax = r.pts[k * 2] - ox, az = r.pts[k * 2 + 1] - oz, bx = r.pts[k * 2 + 2] - ox, bz = r.pts[k * 2 + 3] - oz;
        if (Math.max(ax, bx) < -8 || Math.max(az, bz) < -8 || Math.min(ax, bx) > size + 8 || Math.min(az, bz) > size + 8) continue;
        out.push(ax, az, bx, bz, w);
      }
    }
    return new Float32Array(out);
  }

  /** Outlines of the houses of a level 14 tile that touch a square: number of corners, then x, z of each, in metres from its corner. */
  housesIn(x: number, y: number, ox: number, oz: number, size: number): Float32Array {
    const t = this.tiles.get(`${x}/${y}`), out: number[] = [];
    if (!t?.data) return new Float32Array(0);
    const { outline: o, outlineAt: at } = t.data, dx = t.ox - ox, dz = t.oz - oz;
    for (let i = 0; i + 1 < at.length; i++) {
      const px = o[at[i] * 2] + dx, pz = o[at[i] * 2 + 1] + dz;
      if (px < -60 || pz < -60 || px > size + 60 || pz > size + 60) continue;
      out.push(at[i + 1] - at[i]);
      for (let k = at[i]; k < at[i + 1]; k++) out.push(o[k * 2] + dx, o[k * 2 + 1] + dz);
    }
    return new Float32Array(out);
  }

  dispose() {
    this.closed = true;
    this.worker.terminate();
    this.real?.dispose();
    for (const t of this.tiles.values()) this.dropTile(t);
    this.cableGroup.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.houseMat.dispose();
    this.cabinMat.dispose();
    this.solid.dispose();
    this.group.removeFromParent();
  }
}
