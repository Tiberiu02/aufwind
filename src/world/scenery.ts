/**
 * What stands on the terrain near the player: forests, houses and cableways from
 * OpenStreetMap, coloured from the aerial photo underneath so they blend into it.
 */
import * as THREE from 'three';
import { clamp, hash2, lerp, smoothstep } from '../core/math';
import { NearShade } from '../render/nearShade';
import { solidMaterial } from '../render/objects';
import { tint, merge, lin, type V3 } from '../render/sdf';
import type { Quality } from '../render/stage';
import { COVER, COVER_N, type Label, type VectorReply, type VectorRequest } from '../workers/vector.worker';
import type { GeoFrame } from './geo';
import { makePlants, plantMaterial, type PlantKind } from './plants';
import { VECTOR } from './sources';
import type { Terrain } from './terrain';

const Z = 14;
const SPLIT = 8; // tree chunks per tile side
/** Crown radius as a share of the height. */
const CROWN: Record<PlantKind, number> = { spruce: 0.2, pine: 0.25, broad: 0.4, palm: 0.28, bush: 0.75 };
type Flora = 'alpine' | 'mixed' | 'pine' | 'tropical' | 'shrub';

interface Chunk {
  key: string;
  x: number;
  z: number;
  meshes: { kind: PlantKind; near: THREE.Mesh; far: THREE.Mesh; count: number }[];
  /** x, y, z, height for collisions. */
  trees: Float32Array;
  shade: THREE.Mesh | null;
  res: number;
  used: number;
}

interface Tile {
  key: string;
  state: 'loading' | 'ready' | 'failed';
  x: number;
  y: number;
  ox: number;
  oz: number;
  size: number;
  data: VectorReply | null;
  houses: THREE.InstancedMesh[];
  shade: THREE.Mesh | null;
  houseRes: number;
  used: number;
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

interface Cable {
  kind: string;
  pts: THREE.Vector3[];
  length: number;
  cabins: number;
}

export class Scenery {
  readonly group = new THREE.Group();
  readonly labels: Label[] = [];
  private readonly worker: Worker;
  private readonly tiles = new Map<string, Tile>();
  private readonly chunks = new Map<string, Chunk>();
  private readonly waits = new Map<number, (r: VectorReply) => void>();
  private readonly plants = makePlants();
  private readonly plantMat = plantMaterial();
  private readonly houseMat = solidMaterial({ instanced: true, house: true, side: THREE.DoubleSide });
  private readonly cabinMat = solidMaterial({ instanced: true });
  private readonly solid = solidMaterial();
  private readonly geoGable: THREE.BufferGeometry;
  private readonly geoWalls: THREE.BufferGeometry;
  private readonly geoFlat: THREE.BufferGeometry;
  private url = '';
  private nextId = 1;
  private frame = 0;
  private buildQueue: string[] = [];
  private near: Solid[] = [];
  private nearX = 1e9;
  private nearZ = 1e9;
  private readonly cables: Cable[] = [];
  private readonly cableKeys = new Set<string>();
  private readonly cableGroup = new THREE.Group();
  private cabins: THREE.InstancedMesh | null = null;
  private readonly labelTiles = new Set<string>();
  private readonly rgb: [number, number, number] = [0, 0, 0];
  private time = 0;
  private readonly tmpN = new THREE.Vector3();
  loadedTiles = 0;
  readonly shade: NearShade;
  /** Strips kept free of trees: the take-off run and the landing field. */
  readonly clear: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];

  private cleared(x: number, z: number) {
    for (const c of this.clear) {
      const dx = c.bx - c.ax, dz = c.bz - c.az, t = clamp(((x - c.ax) * dx + (z - c.az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(x - c.ax - dx * t, z - c.az - dz * t) < c.r) return true;
    }
    return false;
  }

  constructor(private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly q: Quality, private readonly flora: Flora, private readonly alpineHouses: boolean) {
    this.worker = new Worker(new URL('../workers/vector.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<VectorReply>) => {
      this.waits.get(e.data.id)?.(e.data);
      this.waits.delete(e.data.id);
    };
    this.shade = q.name === 'low' ? new NearShade(420, 512) : q.name === 'medium' ? new NearShade(640, 1024) : q.name === 'high' ? new NearShade(760, 1024) : new NearShade(900, 2048);
    this.geoGable = gableRoof();
    this.geoWalls = walls();
    this.geoFlat = flatRoof();
    this.group.add(this.cableGroup);
    void fetch(VECTOR.tilejson, { credentials: 'omit' }).then((r) => r.json()).then((j: { tiles: string[] }) => { this.url = j.tiles[0]; }).catch(() => {});
  }

  private ask(z: number, x: number, y: number, labelsOnly: boolean): Promise<VectorReply> {
    const id = this.nextId++, o = this.geo.tileOrigin(z, x, y);
    return new Promise((res) => {
      this.waits.set(id, res);
      this.worker.postMessage({ id, url: this.url, z, x, y, ox: o.x, oz: o.z, size: this.geo.tileSize(z), labelsOnly } satisfies VectorRequest);
    });
  }

  /** Names of far peaks and towns, from the four overview tiles around a point. */
  private loadLabels(x: number, z: number) {
    const c = this.geo.tileAt(10, x, z), cx = Math.floor(c.x - 0.5), cy = Math.floor(c.y - 0.5);
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const k = `${cx + i}/${cy + j}`;
      if (this.labelTiles.has(k)) continue;
      this.labelTiles.add(k);
      void this.ask(10, cx + i, cy + j, true).then((r) => this.labels.push(...r.labels));
    }
  }

  update(dt: number, cam: THREE.Vector3, focus: { x: number; y: number; z: number }) {
    this.frame++;
    this.time += dt;
    if (!this.url) return;
    if (this.frame % 60 === 1 || !this.labelTiles.size) this.loadLabels(focus.x, focus.z);
    const size = this.geo.tileSize(Z);
    if (this.frame % 12 === 1) {
      // ---- which map tiles are needed
      const reach = Math.max(this.q.scenery * 1.15, 1200);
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
      for (const [k, t] of this.tiles) if (t.state !== 'loading' && this.frame - t.used > 900) { this.dropTile(t); this.tiles.delete(k); }
      if (this.pendingCables.length) this.buildCables();
      this.pickChunks(cam);
      for (const t of this.tiles.values()) if (t.state === 'ready' && t.data) this.refreshHouses(t, cam);
    }
    // A little building work every frame keeps the motion smooth.
    const t0 = performance.now();
    while (this.buildQueue.length && performance.now() - t0 < 3) this.buildChunk(this.buildQueue.shift()!);
    this.moveCabins();
  }

  private loadTile(x: number, y: number) {
    const o = this.geo.tileOrigin(Z, x, y), key = `${x}/${y}`;
    const t: Tile = { key, state: 'loading', x, y, ox: o.x, oz: o.z, size: this.geo.tileSize(Z), data: null, houses: [], shade: null, houseRes: Infinity, used: this.frame };
    this.tiles.set(key, t);
    void this.ask(Z, x, y, false).then((r) => {
      t.state = r.ok ? 'ready' : 'failed';
      t.data = r;
      if (!r.ok) return;
      this.loadedTiles++;
      for (const l of r.lines) this.addCable(l.kind, l.pts);
    });
  }

  // ------------------------------------------------------------------ trees

  private pickChunks(cam: THREE.Vector3) {
    const s = this.geo.tileSize(Z) / SPLIT, R = this.q.scenery;
    this.plantMat.uniforms.uFar.value = R;
    const c = this.geo.tileAt(Z, cam.x, cam.z);
    const ci = Math.floor(c.x * SPLIT), cj = Math.floor(c.y * SPLIT), n = Math.ceil(R / s) + 1;
    const todo: { k: string; d: number }[] = [];
    let total = 0;
    const live: { c: Chunk; d: number }[] = [];
    const origin = this.geo.tileOrigin(Z, 0, 0);
    for (let j = cj - n; j <= cj + n; j++) for (let i = ci - n; i <= ci + n; i++) {
      const x = origin.x + (i + 0.5) * s, z = origin.z + (j + 0.5) * s;
      const d = Math.max(0, Math.hypot(x - cam.x, z - cam.z) - s * 0.71);
      if (d > R) continue;
      const k = `${i}/${j}`, ch = this.chunks.get(k);
      const t = this.tiles.get(`${Math.floor(i / SPLIT)}/${Math.floor(j / SPLIT)}`);
      if (!t || t.state !== 'ready') continue;
      if (ch) {
        ch.used = this.frame;
        live.push({ c: ch, d });
        // finer ground has arrived: set the trees on it again
        if (ch.res > this.terrain.resolutionAt(ch.x, ch.z) * 1.9 && d < R * 0.7) todo.push({ k, d: d + 60 });
      } else if (this.terrain.resolutionAt(x, z) < 14) todo.push({ k, d });
    }
    todo.sort((a, b) => a.d - b.d);
    this.buildQueue = todo.slice(0, 60).map((t) => t.k);
    for (const [k, ch] of this.chunks) if (this.frame - ch.used > 240) { this.dropChunk(ch); this.chunks.delete(k); }

    // Thin out with distance and stay inside the budget.
    live.sort((a, b) => a.d - b.d);
    for (const { c: ch, d } of live) {
      const keep = d < 220 ? 1 : lerp(1, 0.3, smoothstep(220, R, d));
      for (const m of ch.meshes) {
        const cnt = Math.min(Math.round(m.count * keep), Math.max(0, this.q.trees - total));
        total += cnt;
        const near = d < 190;
        m.near.visible = near && cnt > 0;
        m.far.visible = !near && cnt > 0;
        const g = (near ? m.near : m.far).geometry as THREE.InstancedBufferGeometry;
        g.instanceCount = cnt;
      }
    }
  }

  private buildChunk(key: string) {
    const [i, j] = key.split('/').map(Number);
    const tile = this.tiles.get(`${Math.floor(i / SPLIT)}/${Math.floor(j / SPLIT)}`);
    if (!tile?.data) return;
    const old = this.chunks.get(key);
    if (old) this.dropChunk(old);
    const s = tile.size / SPLIT;
    const x0 = tile.ox + (i - tile.x * SPLIT) * s, z0 = tile.oz + (j - tile.y * SPLIT) * s;
    const cover = tile.data.cover, N = COVER_N, rgb = this.rgb;
    const per = COVER_N / SPLIT;
    const res = this.terrain.resolutionAt(x0 + s / 2, z0 + s / 2);
    const lists = new Map<PlantKind, number[]>();
    const tr: number[] = [], sa: number[] = [], sb: number[] = [];
    const step = this.flora === 'shrub' ? 7 : 8.4, n = Math.floor(s / step);
    const order: number[] = [];
    for (let k = 0; k < n * n; k++) order.push(k);
    // Stable shuffle, so thinning removes trees evenly.
    order.sort((a, b) => hash2(a, i * 31 + j, 5) - hash2(b, i * 31 + j, 5));
    const dry = this.flora === 'shrub', tropic = this.flora === 'tropical';
    for (const k of order) {
      const u = k % n, v = (k / n) | 0;
      const h1 = hash2(u + i * 977, v + j * 613, 1), h2 = hash2(u + i * 977, v + j * 613, 2), h3 = hash2(u + i * 977, v + j * 613, 3), h4 = hash2(u + i * 977, v + j * 613, 4);
      const fx = (u + 0.1 + 0.8 * h1) / n, fz = (v + 0.1 + 0.8 * h2) / n;
      const x = x0 + fx * s, z = z0 + fz * s;
      const cv = cover[Math.min(N - 1, ((j - tile.y * SPLIT) * per + fz * per) | 0) * N + Math.min(N - 1, ((i - tile.x * SPLIT) * per + fx * per) | 0)];
      if (cv === COVER.water || cv === COVER.ice || cv === COVER.rock || cv === COVER.sand || this.cleared(x, z)) continue;
      if (!this.terrain.colorAt(x, z, rgb)) continue;
      const [r, g, b] = rgb, l = r * 0.3 + g * 0.59 + b * 0.11;
      const green = g > r * 1.03 && g > b * 1.02;
      const wood = cv === COVER.wood;
      if (wood) { if (l > 118 || (l > 92 && !green)) continue; }
      else if (dry) { if (l > 80 || h3 > 0.55) continue; }
      // Outside mapped forest the photo shows single trees as dark green spots.
      else if (!(green && l < 66 && h3 < (cv === COVER.none ? 0.85 : 0.55))) continue;
      const y = this.terrain.heightAt(x, z);
      if (y < 0.6) continue;
      let kind: PlantKind, h: number;
      if (this.flora === 'alpine') {
        const broad = h4 < (wood ? lerp(0.4, 0, smoothstep(750, 1350, y)) : lerp(0.85, 0, smoothstep(1000, 1550, y)));
        kind = broad ? 'broad' : 'spruce';
        h = broad ? lerp(8, 17, h3) : lerp(24, 7.5, smoothstep(1350, 2050, y)) * lerp(0.65, 1.2, h3);
      } else if (this.flora === 'mixed') {
        const broad = h4 < lerp(0.75, 0.2, smoothstep(500, 1300, y));
        kind = broad ? 'broad' : 'spruce';
        h = (broad ? lerp(9, 18, h3) : lerp(13, 24, h3)) * lerp(1, 0.6, smoothstep(1300, 1900, y));
      } else if (this.flora === 'pine') {
        kind = 'pine';
        h = lerp(8, 17, h3) * lerp(1, 0.55, smoothstep(1500, 2100, y));
      } else if (tropic) {
        kind = h4 < 0.14 && y < 120 ? 'palm' : 'broad';
        h = lerp(8, 17, h3);
      } else {
        kind = 'bush';
        h = lerp(0.8, 2.6, h3);
      }
      const lift = (kind === 'spruce' || kind === 'pine' ? 1.75 : 1.55) * Math.max(1, 52 / Math.max(18, l)); // photo shade is not leaf colour
      // sqrt encoding: the shader squares it
      const tc = (c: number, bias: number) => clamp(Math.sqrt(Math.pow(c / 255, 2.2) * lift * bias) * 255, 14, 235);
      let a = lists.get(kind);
      if (!a) lists.set(kind, (a = []));
      a.push(x - x0, y - 0.3, z - z0, h, tc(r, 0.95), tc(Math.max(g, r * 1.05), 1.04), tc(b, 0.8), h1 * 255);
      tr.push(x, y, z, h);
      const nm = this.terrain.normalAt(x, z, 5, this.tmpN);
      sa.push(x - x0, z - z0, h, h * CROWN[kind]);
      sb.push(-nm.x / nm.y, -nm.z / nm.y, kind === 'spruce' ? 1 : 0, wood ? 0.6 : 1);
    }
    const meshes: Chunk['meshes'] = [];
    for (const [kind, a] of lists) {
      const cnt = a.length / 8, pos = new Float32Array(cnt * 4), tn = new Uint8Array(cnt * 4);
      for (let q = 0; q < cnt; q++) for (let c = 0; c < 4; c++) { pos[q * 4 + c] = a[q * 8 + c]; tn[q * 4 + c] = a[q * 8 + 4 + c]; }
      const ip = new THREE.InstancedBufferAttribute(pos, 4), it = new THREE.InstancedBufferAttribute(tn, 4, true);
      const make = (src: THREE.InstancedBufferGeometry) => {
        const g = new THREE.InstancedBufferGeometry();
        for (const nme of ['position', 'normal', 'shade']) g.setAttribute(nme, src.attributes[nme]);
        g.setIndex(src.index);
        g.setAttribute('iPos', ip); g.setAttribute('iTint', it);
        g.instanceCount = cnt;
        const cy = this.terrain.heightAt(x0 + s / 2, z0 + s / 2);
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(s / 2, cy, s / 2), s * 1.5);
        const m = new THREE.Mesh(g, this.plantMat);
        m.position.set(x0, 0, z0);
        m.visible = false;
        this.group.add(m);
        return m;
      };
      meshes.push({ kind, near: make(this.plants[kind][0]), far: make(this.plants[kind][1]), count: cnt });
    }
    this.chunks.set(key, { key, x: x0 + s / 2, z: z0 + s / 2, meshes, trees: new Float32Array(tr), shade: sa.length ? this.shade.addTrees(sa, sb, x0, z0) : null, res, used: this.frame });
    this.nearX = 1e9;
  }

  private dropChunk(c: Chunk) {
    if (c.shade) this.shade.remove(c.shade);
    c.shade = null;
    for (const m of c.meshes) for (const x of [m.near, m.far]) {
      this.group.remove(x);
      // only the per-chunk buffers belong to this geometry
      for (const nme of ['position', 'normal', 'shade']) x.geometry.deleteAttribute(nme);
      x.geometry.setIndex(null);
      x.geometry.dispose();
    }
    c.meshes = [];
  }

  // ------------------------------------------------------------------ houses

  private refreshHouses(t: Tile, cam: THREE.Vector3) {
    const d = Math.hypot(Math.max(t.ox - cam.x, 0, cam.x - t.ox - t.size), Math.max(t.oz - cam.z, 0, cam.z - t.oz - t.size));
    const R = Math.max(1500, this.q.scenery * 1.6);
    for (const m of t.houses) m.visible = d < R;
    if (d > R * 0.9 || !t.data!.houses.length) return;
    const res = this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2);
    if (res > 9 || t.houseRes <= res * 2.1) return;
    for (const m of t.houses) { this.group.remove(m); m.geometry.dispose(); m.dispose(); }
    t.houses = [];
    if (t.shade) this.shade.remove(t.shade);
    const sa: number[] = [], sb: number[] = [];
    t.houseRes = res;
    const H = t.data!.houses, n = H.length / 6, rgb = this.rgb;
    const gable: number[] = [], flat: number[] = [];
    for (let i = 0; i < n; i++) {
      const area = 4 * H[i * 6 + 2] * H[i * 6 + 3], h = H[i * 6 + 5];
      if (this.alpineHouses ? area < 700 && h < 17 : area < 140 && h < 9 && hash2(i, t.x) < 0.45) gable.push(i); else flat.push(i);
    }
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const paletteA: V3[] = ['#efebe1', '#e4dccb', '#80604a', '#64493a', '#f4f1ea', '#a88b70', '#dcd6ca', '#eae2cf', '#94765d'].map(lin);
    const paletteB: V3[] = ['#efece4', '#dcd7cc', '#d5c8b2', '#ebe0ca', '#c7c2b8', '#d9bba6', '#f3f1ea'].map(lin);
    const palette = this.alpineHouses ? paletteA : paletteB;
    const build = (list: number[], roofGeo: THREE.BufferGeometry, isGable: boolean) => {
      if (!list.length) return;
      const W = new THREE.InstancedMesh(this.geoWalls.clone(), this.houseMat, list.length), T = new THREE.InstancedMesh(roofGeo.clone(), this.houseMat, list.length);
      const tw = new Float32Array(list.length * 4), tt = new Float32Array(list.length * 4);
      list.forEach((i, k) => {
        const o = i * 6, x = H[o], z = H[o + 1], hl = H[o + 2], hw = H[o + 3], a = H[o + 4];
        const y = this.terrain.heightAt(x, z);
        const c = Math.cos(a), sn = Math.sin(a);
        // lowest corner decides how far the walls reach down
        let lo = y;
        for (const [u, v] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) lo = Math.min(lo, this.terrain.heightAt(x + u * hl * c - v * hw * sn, z + u * hl * sn + v * hw * c));
        const total = Math.max(3, H[o + 5] || 5);
        const rise = isGable ? clamp(hw * 0.62, 1, 4.5) : 0;
        const eave = Math.max(2.6, isGable ? Math.max(total - rise * 0.6, 3.4) : total);
        Q.setFromAxisAngle(up, -a);
        P.set(x - t.ox, lo - 0.5, z - t.oz);
        M.compose(P, Q, S.set(hl, y + eave - lo + 0.5, hw));
        W.setMatrixAt(k, M);
        P.y = y + eave;
        M.compose(P, Q, S.set(hl + (isGable ? 0.7 : 0), isGable ? rise : 0.35, hw + (isGable ? 0.7 : 0)));
        T.setMatrixAt(k, M);
        const pick = palette[(hash2(i, t.y, 7) * palette.length) | 0], col = t.data!.houseColor[i];
        let w: V3 = pick;
        if (col >= 0) { const c = lin('#' + col.toString(16).padStart(6, '0')), k2 = Math.max(...c) < 0.2 ? 0.6 : 0.2; w = [lerp(c[0], pick[0], k2), lerp(c[1], pick[1], k2), lerp(c[2], pick[2], k2)]; } // mapped colours tend to be extreme
        const dim = 0.8 + 0.3 * hash2(i, t.x, 9);
        tw.set([w[0] * dim, w[1] * dim, w[2] * dim, 1], k * 4);
        if (this.terrain.colorAt(x, z, rgb)) {
          const f = (v: number) => Math.pow(v / 255, 2.2) * 1.15;
          let r = f(rgb[0]), g = f(rgb[1]), b = f(rgb[2]);
          if (g > r) { const m = (r + g + b) / 3; r = m * 1.25; g = m * 0.95; b = m * 0.85; } // tree over the roof
          tt.set([r, g, b, 1], k * 4);
        } else tt.set([0.22, 0.12, 0.08, 1], k * 4);
      });
      W.geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tw, 4));
      T.geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tt, 4));
      for (const m of [W, T]) {
        m.position.set(t.ox, 0, t.oz);
        m.computeBoundingSphere();
        m.frustumCulled = true;
        this.group.add(m);
        t.houses.push(m);
      }
    };
    build(gable, this.geoGable, true);
    build(flat, this.geoFlat, false);
    for (let i = 0; i < n; i++) {
      const o = i * 6, nm = this.terrain.normalAt(H[o], H[o + 1], 8, this.tmpN);
      sa.push(H[o] - t.ox, H[o + 1] - t.oz, H[o + 2], H[o + 3]);
      sb.push(H[o + 4], Math.max(3, H[o + 5]), -nm.x / nm.y, -nm.z / nm.y);
    }
    t.shade = this.shade.addHouses(sa, sb, t.ox, t.oz);
    this.nearX = 1e9;
  }

  private dropTile(t: Tile) {
    if (t.shade) this.shade.remove(t.shade);
    t.shade = null;
    for (const m of t.houses) { this.group.remove(m); m.geometry.dispose(); m.dispose(); }
    t.houses = [];
    t.data = null;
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
    this.buildCables();
  }
  private readonly pendingCables: { kind: string; ax: number; az: number; bx: number; bz: number; L: number }[] = [];

  private buildCables() {
    const left: typeof this.pendingCables = [];
    for (const c of this.pendingCables) {
      if (this.terrain.resolutionAt(c.ax, c.az) > 30 || this.terrain.resolutionAt(c.bx, c.bz) > 30) { left.push(c); continue; }
      const clear = c.kind === 'cable_car' ? 16 : c.kind === 'chair_lift' ? 8 : 11;
      const n = Math.max(2, Math.ceil(c.L / 40)), prof: [number, number][] = [];
      for (let k = 0; k <= n; k++) {
        const t = k / n, end = k === 0 || k === n;
        prof.push([t * c.L, this.terrain.heightAt(lerp(c.ax, c.bx, t), lerp(c.az, c.bz, t)) + (end ? 7 : clear)]);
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
      const line: THREE.Vector3[] = [];
      const maxSpan = c.kind === 'cable_car' ? 1e9 : 260;
      for (let k = 0; k + 1 < hull.length; k++) {
        const [d0, y0] = hull[k], [d1, y1] = hull[k + 1], parts = Math.max(1, Math.ceil((d1 - d0) / maxSpan));
        for (let p = 0; p < parts; p++) {
          const e0 = lerp(d0, d1, p / parts), e1 = lerp(d0, d1, (p + 1) / parts), h0 = lerp(y0, y1, p / parts), h1 = lerp(y0, y1, (p + 1) / parts);
          const sag = Math.min(18, (e1 - e0) ** 2 / 9000);
          for (let s = 0; s < 6; s++) { const u = s / 6; line.push(at(lerp(e0, e1, u), lerp(h0, h1, u) - 4 * sag * u * (1 - u))); }
          if (!(k === 0 && p === 0)) this.tower(at(e0, h0), c, h0);
        }
      }
      line.push(at(c.L, hull[hull.length - 1][1]));
      let len = 0;
      for (let k = 1; k < line.length; k++) len += line[k].distanceTo(line[k - 1]);
      const cab = c.kind === 'cable_car' ? 2 : Math.floor(len / (c.kind === 'chair_lift' ? 45 : 95)) * 2;
      this.cables.push({ kind: c.kind, pts: line, length: len, cabins: cab });
      const dir = new THREE.Vector3(c.bx - c.ax, 0, c.bz - c.az).normalize(), side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(2.4);
      for (const s of [-1, 1]) this.wire(line.map((p) => p.clone().addScaledVector(side, s)));
      this.rebuildCabins();
    }
    this.pendingCables.length = 0;
    this.pendingCables.push(...left);
  }

  private wire(pts: THREE.Vector3[]) {
    // thin three-sided tube: visible from far away yet cheap
    const o = pts[0], pos: number[] = [], nor: number[] = [], idx: number[] = [];
    pts.forEach((p, k) => {
      for (let s = 0; s < 3; s++) {
        const a = (s / 3) * Math.PI * 2;
        pos.push(p.x - o.x + Math.cos(a) * 0.07, p.y - o.y + Math.sin(a) * 0.07, p.z - o.z + Math.cos(a) * 0.07);
        nor.push(Math.cos(a) * 0.7, Math.sin(a), Math.cos(a) * 0.7);
      }
      if (k) for (let s = 0; s < 3; s++) { const a = (k - 1) * 3 + s, b = (k - 1) * 3 + ((s + 1) % 3); idx.push(a, b, a + 3, b, b + 3, a + 3); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(tint(g, 0.03, 0.03, 0.035, 0.2), this.solid);
    m.geometry.computeBoundingSphere();
    m.position.copy(o);
    this.cableGroup.add(m);
  }

  private tower(p: THREE.Vector3, c: { ax: number; az: number; bx: number; bz: number }, top: number) {
    const y = this.terrain.heightAt(p.x, p.z), h = Math.max(4, top - y);
    const mast = new THREE.CylinderGeometry(0.28, 0.5, h + 2, 8); mast.translate(0, h / 2 - 1, 0);
    const arm = new THREE.BoxGeometry(0.35, 0.35, 5.6); arm.translate(0, h, 0);
    const g = merge([tint(mast, 0.42, 0.44, 0.45, 0.1), tint(arm, 0.42, 0.44, 0.45, 0.1)]);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.solid);
    m.position.set(p.x, y, p.z);
    m.rotation.y = -Math.atan2(c.bz - c.az, c.bx - c.ax);
    this.cableGroup.add(m);
  }

  private rebuildCabins() {
    const n = this.cables.reduce((s, c) => s + c.cabins, 0);
    if (this.cabins) { this.cableGroup.remove(this.cabins); this.cabins.geometry.dispose(); this.cabins.dispose(); this.cabins = null; }
    if (!n) return;
    const body = new THREE.BoxGeometry(2, 1.9, 1.9, 1, 1, 1); body.translate(0, -3.1, 0);
    const win = new THREE.BoxGeometry(2.04, 0.8, 1.94); win.translate(0, -2.9, 0);
    const hang = new THREE.BoxGeometry(0.1, 2.2, 0.1); hang.translate(0, -1.1, 0);
    const g = merge([tint(body, 0.62, 0.05, 0.05, 0.4), tint(win, 0.03, 0.04, 0.05, 0.9), tint(hang, 0.3, 0.3, 0.32, 0.2)]);
    const m = new THREE.InstancedMesh(g, this.cabinMat, n);
    g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(n * 4).fill(0), 4));
    m.frustumCulled = false;
    this.cabins = m;
    this.cableGroup.add(m);
  }

  private moveCabins() {
    const m = this.cabins;
    if (!m) return;
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), D = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let k = 0;
    // Instances are placed relative to the first cable to keep numbers small.
    const base = this.cables[0].pts[0];
    m.position.copy(base);
    for (const c of this.cables) {
      const v = c.kind === 'cable_car' ? 8 : c.kind === 'chair_lift' ? 2.5 : 5.5, loop = c.length * 2;
      for (let i = 0; i < c.cabins; i++) {
        let s = (this.time * v + (i / c.cabins) * loop) % loop;
        const back = s > c.length;
        if (back) s = loop - s;
        let a = 0;
        while (a < c.pts.length - 2) {
          const l = c.pts[a].distanceTo(c.pts[a + 1]);
          if (s <= l) break;
          s -= l; a++;
        }
        const p = c.pts[a], q = c.pts[a + 1], l = p.distanceTo(q) || 1;
        D.copy(q).sub(p).setY(0).normalize();
        P.lerpVectors(p, q, clamp(s / l, 0, 1)).sub(base);
        P.x += -D.z * (back ? 2.4 : -2.4); P.z += D.x * (back ? 2.4 : -2.4);
        Q.setFromAxisAngle(up, -Math.atan2(D.z, D.x));
        M.compose(P, Q, S);
        m.setMatrixAt(k++, M);
      }
    }
    m.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ collisions

  private gather(x: number, z: number) {
    this.near.length = 0;
    this.nearX = x; this.nearZ = z;
    const R = 54;
    for (const c of this.chunks.values()) {
      if (Math.abs(c.x - x) > 170 || Math.abs(c.z - z) > 170) continue;
      const t = c.trees;
      for (let i = 0; i < t.length; i += 4) if (Math.abs(t[i] - x) < R && Math.abs(t[i + 2] - z) < R) {
        if (t[i + 3] > 3) this.near.push({ x: t[i], z: t[i + 2], y0: t[i + 1], y1: t[i + 1] + t[i + 3] * 0.9, r: t[i + 3] * 0.11 + 0.3, tree: true, hl: 0, hw: 0, a: 0 });
      }
    }
    for (const t of this.tiles.values()) {
      if (!t.houses.length || x < t.ox - 60 || z < t.oz - 60 || x > t.ox + t.size + 60 || z > t.oz + t.size + 60) continue;
      const H = t.data!.houses;
      for (let i = 0; i < H.length; i += 6) if (Math.abs(H[i] - x) < R + 30 && Math.abs(H[i + 1] - z) < R + 30) {
        const y = this.terrain.heightAt(H[i], H[i + 1]);
        this.near.push({ x: H[i], z: H[i + 1], y0: y - 2, y1: y + Math.max(3, H[i + 5]) + 0.8, r: 0, tree: false, hl: H[i + 2], hw: H[i + 3], a: H[i + 4] });
      }
    }
  }

  obstacle(x: number, y: number, z: number, r: number): 'tree' | 'house' | 'line' | null {
    if (Math.hypot(x - this.nearX, z - this.nearZ) > 32) this.gather(x, z);
    for (const o of this.near) {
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
  get treeChunks() {
    return this.chunks.size;
  }

  dispose() {
    this.worker.terminate();
    for (const c of this.chunks.values()) this.dropChunk(c);
    for (const t of this.tiles.values()) this.dropTile(t);
    this.cableGroup.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    for (const k of Object.values(this.plants)) for (const g of k) g.dispose();
    this.plantMat.dispose();
    this.houseMat.dispose();
    this.cabinMat.dispose();
    this.solid.dispose();
    this.shade.dispose();
    this.group.removeFromParent();
  }
}

// ---------------------------------------------------------------------- house parts, unit size

const white: V3 = [1, 1, 1];

/** Four walls, 1 high, with rows of windows painted in. */
function walls(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(2, 1, 2);
  g.translate(0, 0.5, 0);
  return tint(g, ...white, 0.02);
}
function flatRoof(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(2, 1, 2);
  g.translate(0, 0.5, 0);
  return tint(g, ...white, 0);
}
/** Gable roof with the ridge along x, plus the triangular walls under it. */
function gableRoof(): THREE.BufferGeometry {
  const p = [-1, 0, -1, 1, 0, -1, 1, 1, 0, -1, 1, 0, -1, 0, 1, 1, 0, 1, 1, 1, 0, -1, 1, 0, -0.93, 0, -0.93, -0.93, 0, 0.93, -0.93, 0.95, 0, 0.93, 0, -0.93, 0.93, 0, 0.93, 0.93, 0.95, 0];
  const n = [0, 0.7, -0.7, 0, 0.7, -0.7, 0, 0.7, -0.7, 0, 0.7, -0.7, 0, 0.7, 0.7, 0, 0.7, 0.7, 0, 0.7, 0.7, 0, 0.7, 0.7, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n), 3));
  g.setIndex([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 8, 9, 10, 11, 13, 12]);
  return tint(g, ...white, 0.03);
}
