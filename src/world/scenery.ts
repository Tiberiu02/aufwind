/**
 * What stands on the terrain near the player: forests, houses and cableways from
 * OpenStreetMap, coloured from the aerial photo underneath so they blend into it.
 */
import * as THREE from 'three';
import { clamp, hash2, lerp } from '../core/math';
import { solidMaterial } from '../render/objects';
import { tint, merge, lin, type V3 } from '../render/sdf';
import type { Quality } from '../render/stage';
import type { Label, VectorReply, VectorRequest } from '../workers/vector.worker';
import type { GeoFrame } from './geo';
import type { Forest } from './forest';
import { VECTOR } from './sources';
import type { Terrain } from './terrain';

const Z = 14;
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
  private readonly waits = new Map<number, (r: VectorReply) => void>();
  private readonly houseMat = solidMaterial({ instanced: true, house: true, side: THREE.DoubleSide });
  private readonly cabinMat = solidMaterial({ instanced: true });
  private readonly solid = solidMaterial();
  private readonly geoGable: THREE.BufferGeometry;
  private readonly geoWalls: THREE.BufferGeometry;
  private readonly geoFlat: THREE.BufferGeometry;
  private url = '';
  private nextId = 1;
  private frame = 0;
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
  loadedTiles = 0;
  forest: Forest | null = null;

  constructor(private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly q: Quality, private readonly alpineHouses: boolean) {
    this.worker = new Worker(new URL('../workers/vector.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<VectorReply>) => {
      this.waits.get(e.data.id)?.(e.data);
      this.waits.delete(e.data.id);
    };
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
      for (const [k, t] of this.tiles) if (t.state !== 'loading' && this.frame - t.used > 900) { this.dropTile(t); this.tiles.delete(k); }
      if (this.pendingCables.length) this.buildCables();
      for (const t of this.tiles.values()) if (t.state === 'ready' && t.data) this.refreshHouses(t, cam);
    }
    this.moveCabins();
  }

  private loadTile(x: number, y: number) {
    const o = this.geo.tileOrigin(Z, x, y), key = `${x}/${y}`;
    const t: Tile = { key, state: 'loading', x, y, ox: o.x, oz: o.z, size: this.geo.tileSize(Z), data: null, houses: [], houseRes: Infinity, used: this.frame };
    this.tiles.set(key, t);
    void this.ask(Z, x, y, false).then((r) => {
      t.state = r.ok ? 'ready' : 'failed';
      t.data = r;
      if (!r.ok) return;
      this.loadedTiles++;
      for (const l of r.lines) this.addCable(l.kind, l.pts);
    });
  }

  // ------------------------------------------------------------------ houses

  private refreshHouses(t: Tile, cam: THREE.Vector3) {
    const d = Math.hypot(Math.max(t.ox - cam.x, 0, cam.x - t.ox - t.size), Math.max(t.oz - cam.z, 0, cam.z - t.oz - t.size));
    const R = this.q.scenery;
    for (const m of t.houses) m.visible = d < R;
    if (d > R * 0.9 || !t.data!.houses.length) return;
    const res = this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2);
    if (res > 9 || t.houseRes <= res * 2.1) return;
    for (const m of t.houses) { this.group.remove(m); m.geometry.dispose(); m.dispose(); }
    t.houses = [];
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
        if (this.terrain.colorAt(x, z, rgb, true)) {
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
    this.nearX = 1e9;
  }

  private dropTile(t: Tile) {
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
    this.forest?.each(x, z, R, (tx, ty, tz, h, r) => { if (h > 3) this.near.push({ x: tx, z: tz, y0: ty, y1: ty + h * 0.93, r: Math.min(r * 0.72, h * 0.3) + 0.2, tree: true, hl: 0, hw: 0, a: 0 }); });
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
  /** Land cover of a level 14 tile, once it has arrived. */
  coverOf(x: number, y: number): Uint8Array | null {
    const t = this.tiles.get(`${x}/${y}`);
    return t?.data ? t.data.cover : null;
  }

  dispose() {
    this.worker.terminate();
    for (const t of this.tiles.values()) this.dropTile(t);
    this.cableGroup.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.houseMat.dispose();
    this.cabinMat.dispose();
    this.solid.dispose();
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
